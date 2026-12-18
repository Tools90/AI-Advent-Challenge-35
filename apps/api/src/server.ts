import Fastify from "fastify";
import cors from "@fastify/cors";
import dotenv from "dotenv";
import MiniSearch from "minisearch";
import { createHash, randomUUID } from "node:crypto";
import { promises as fs, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  agentModelCallsTotal,
  agentRepeatedRequestsTotal,
  agentRequestDurationSeconds,
  agentRequestsTotal,
  agentToolCallsTotal,
  cacheRequestsTotal,
  circuitBreakerState,
  dailyBudgetLimitUsd,
  dailyBudgetRejectionsTotal,
  dailyBudgetSpentUsd,
  fallbackResponsesTotal,
  httpRequestDurationSeconds,
  httpRequestsTotal,
  llmCostUsdTotal,
  llmErrorsTotal,
  llmRequestDurationSeconds,
  llmRequestsTotal,
  llmRetriesTotal,
  llmTimeoutsTotal,
  llmTokensTotal,
  metricsRegister,
  queueDepth,
  queueRejectionsTotal,
  queueWaitSeconds,
  routeRequestsTotal,
  userRateLimitRejectionsTotal,
} from "./metrics";
import {
  appendTelemetry,
  applyToolToState,
  applyUsageToState,
  createTelemetryState,
  estimateCostUsd,
  readTelemetryEvents,
  type DeepSeekUsage,
  type TelemetryEvent,
  type TelemetryState,
} from "./telemetry";
import {
  appendConversationMessages,
  getConversationContext,
  resetConversations,
  summarizeConversationIfNeeded,
} from "./conversation";
import {
  BENCHMARK_RESULTS_FILE,
  BENCHMARK_SCENARIOS,
  appendBenchmarkResult,
  clearBenchmarkResults,
  loadBenchmarkResults,
  loadDay33Baseline,
  type BenchmarkMode,
  type BenchmarkRequestResult,
  type BenchmarkRunRecord,
} from "./benchmarks";
import {
  AgentRequestSchema,
  AgentResponseSchema,
  ConfirmRequestSchema,
  ConfirmResponseSchema,
  DeleteWorkoutResponseSchema,
  ExerciseSchema,
  InitialStateResponseSchema,
  WorkoutSchema,
  type AgentResponse,
  type Exercise,
  type PendingAction,
  type ToolTrace,
  type Workout,
} from "@aitrainer/contracts";

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
dotenv.config({ path: resolve(ROOT_DIR, ".env") });

const PORT = Number(process.env.PORT ?? 8787);
const DATA_FILE = process.env.DATA_FILE ?? resolve(dirname(fileURLToPath(import.meta.url)), "../data/trainer.json");
const DEEPSEEK_BASE_URL = (process.env.DEEPSEEK_BASE_URL ?? "https://api.deepseek.com").replace(/\/$/, "");
const DEEPSEEK_MODEL_COMPLEX =
  process.env.DEEPSEEK_MODEL_COMPLEX ?? process.env.DEEPSEEK_MODEL_PRIMARY ?? process.env.DEEPSEEK_MODEL ?? "deepseek-v4-pro";
const DEEPSEEK_MODEL_SIMPLE = process.env.DEEPSEEK_MODEL_SIMPLE ?? "deepseek-flash";
const DEEPSEEK_MODEL_FALLBACK = process.env.DEEPSEEK_MODEL_FALLBACK ?? DEEPSEEK_MODEL_SIMPLE;
const DEEPSEEK_MODEL = DEEPSEEK_MODEL_COMPLEX;
const DEEPSEEK_KEY_FILE = process.env.DEEPSEEK_API_KEY_FILE ?? resolve(ROOT_DIR, "api_key.txt");
const DEEPSEEK_API_KEY = process.env.DEEPSEEK_API_KEY?.trim() || readKeyFile(DEEPSEEK_KEY_FILE);

const LLM_TIMEOUT_MS = numberEnv("LLM_TIMEOUT_MS", 15_000);
const SUMMARY_TIMEOUT_MS = numberEnv("SUMMARY_TIMEOUT_MS", 15_000);
const LLM_MAX_RETRIES = Math.max(0, Math.floor(numberEnv("LLM_MAX_RETRIES", 2)));
const LLM_RETRY_BASE_DELAY_MS = numberEnv("LLM_RETRY_BASE_DELAY_MS", 300);
const LLM_RETRY_MAX_DELAY_MS = numberEnv("LLM_RETRY_MAX_DELAY_MS", 2_000);
const LLM_MAX_CONCURRENCY = Math.max(1, Math.floor(numberEnv("LLM_MAX_CONCURRENCY", 2)));
const BENCHMARK_LLM_MAX_CONCURRENCY = Math.max(1, Math.floor(numberEnv("BENCHMARK_LLM_MAX_CONCURRENCY", 3)));
const QUEUE_MAX_SIZE = Math.max(0, Math.floor(numberEnv("QUEUE_MAX_SIZE", 20)));
const QUEUE_TIMEOUT_MS = numberEnv("QUEUE_TIMEOUT_MS", 15_000);
const CIRCUIT_FAILURE_THRESHOLD = Math.max(1, Math.floor(numberEnv("CIRCUIT_BREAKER_FAILURE_THRESHOLD", 3)));
const CIRCUIT_RESET_MS = numberEnv("CIRCUIT_BREAKER_RESET_MS", 30_000);
const USER_RATE_LIMIT_PER_MINUTE = Math.max(0, Math.floor(numberEnv("USER_RATE_LIMIT_PER_MINUTE", 50)));
const USER_RATE_LIMIT_PER_DAY = Math.max(0, Math.floor(numberEnv("USER_RATE_LIMIT_PER_DAY", 500)));
const DAILY_BUDGET_USD = numberEnv("DAILY_BUDGET_USD", 1);
const BUDGET_RESERVATION_USD = numberEnv("BUDGET_RESERVATION_USD", 0.01);
const CACHE_ENABLED = process.env.CACHE_ENABLED !== "false";
const CACHE_TTL_MS = numberEnv("CACHE_TTL_SECONDS", 3600) * 1000;
const CACHE_MAX_ENTRIES = Math.max(1, Math.floor(numberEnv("CACHE_MAX_ENTRIES", 500)));
const CACHE_VERSION = process.env.CACHE_VERSION ?? "v1";
const ALLOW_FAULT_INJECTION = process.env.ALLOW_FAULT_INJECTION !== "false";
const BENCHMARK_BASE_URL = (process.env.BENCHMARK_BASE_URL ?? `http://127.0.0.1:${PORT}`).replace(/\/$/, "");
const OBSERVER_INTERNAL_URL = (process.env.OBSERVER_INTERNAL_URL ?? "http://observer:8788").replace(/\/$/, "");
const BUDGET_FILE = process.env.BUDGET_FILE ?? resolve(dirname(DATA_FILE), "budget.json");

function readKeyFile(path: string): string {
  try {
    return readFileSync(path, "utf8").trim();
  } catch {
    return "";
  }
}

function numberEnv(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const EXERCISES: Exercise[] = [
  { id: "ex-1", name: "Приседания с собственным весом", muscleGroup: "ноги", equipment: "без оборудования", level: "новичок", description: "Базовое упражнение для ног и ягодиц.", technique: "Стопы на ширине плеч, спина прямая, таз уходит назад, колени смотрят по направлению носков.", durationMin: 8 },
  { id: "ex-2", name: "Выпады назад", muscleGroup: "ноги", equipment: "без оборудования", level: "новичок", description: "Одно из лучших упражнений для ног и баланса.", technique: "Шаг назад, оба колена сгибаются до 90 градусов, корпус держится вертикально.", durationMin: 8 },
  { id: "ex-3", name: "Жим ногами в тренажёре", muscleGroup: "ноги", equipment: "тренажёр", level: "новичок", description: "Упражнение для мышц передней поверхности бедра.", technique: "Стопы на платформе, колени не блокировать в верхней точке, поясница прижата.", durationMin: 10 },
  { id: "ex-4", name: "Ягодичный мост", muscleGroup: "ноги", equipment: "без оборудования", level: "новичок", description: "Активирует ягодицы и заднюю поверхность бедра.", technique: "Лёжа на спине, стопы у таза, поднимай таз до прямой линии, вверху сжимай ягодицы.", durationMin: 6 },
  { id: "ex-5", name: "Тяга гантели в наклоне", muscleGroup: "спина", equipment: "гантели", level: "новичок", description: "Упражнение для широчайших мышц спины.", technique: "Наклонись с прямой спиной, тяни гантель к поясу, локоть идёт вдоль корпуса.", durationMin: 10 },
  { id: "ex-6", name: "Подтягивания на перекладине", muscleGroup: "спина", equipment: "без оборудования", level: "средний", description: "Силовое упражнение для спины и рук.", technique: "Хват чуть шире плеч, тянись грудью к перекладине, без раскачивания.", durationMin: 8 },
  { id: "ex-7", name: "Тяга верхнего блока", muscleGroup: "спина", equipment: "тренажёр", level: "новичок", description: "Безопасная альтернатива подтягиваниям.", technique: "Сядь, зафиксируй бёдра, тяни рукоять к верхней части груди, сводя лопатки.", durationMin: 10 },
  { id: "ex-8", name: "Лодочка на животе", muscleGroup: "спина", equipment: "без оборудования", level: "новичок", description: "Укрепляет разгибатели спины без нагрузки на позвоночник.", technique: "Лёжа на животе, одновременно подними руки и ноги, смотри в пол, не запрокидывай голову.", durationMin: 6 },
  { id: "ex-9", name: "Отжимания от пола", muscleGroup: "грудь", equipment: "без оборудования", level: "новичок", description: "Базовое упражнение для груди, плеч и трицепсов.", technique: "Корпус одной линией, ладони под грудью, опускайся до угла 90 градусов, локти под 45 градусов.", durationMin: 8 },
  { id: "ex-10", name: "Жим гантелей лёжа", muscleGroup: "грудь", equipment: "гантели", level: "средний", description: "Развивает грудные мышцы и трицепсы.", technique: "Лёжа на скамье, гантели над грудью, опускай до уровня груди, не разводи локти слишком широко.", durationMin: 10 },
  { id: "ex-11", name: "Жим штанги лёжа", muscleGroup: "грудь", equipment: "штанга", level: "средний", description: "Силовое упражнение для верхней части тела.", technique: "Лопатки сведены, стопы на полу, опускай штангу к нижней части груди, жми вверх по дуге.", durationMin: 12 },
  { id: "ex-12", name: "Планка", muscleGroup: "кор", equipment: "без оборудования", level: "новичок", description: "Статическое упражнение для мышц корпуса.", technique: "Локти под плечами, тело одной линией, живот подтянут, не прогибай поясницу.", durationMin: 5 },
  { id: "ex-13", name: "Скручивания на пресс", muscleGroup: "кор", equipment: "без оборудования", level: "новичок", description: "Упражнение для прямых мышц живота.", technique: "Лёжа на спине, поясница прижата, поднимай лопатки за счёт пресса, не тяни голову руками.", durationMin: 6 },
  { id: "ex-14", name: "Боковая планка", muscleGroup: "кор", equipment: "без оборудования", level: "средний", description: "Укрепляет косые мышцы живота и стабилизаторы.", technique: "Локоть под плечом, тело одной линией, таз не опускай.", durationMin: 5 },
  { id: "ex-15", name: "Махи гантелями в стороны", muscleGroup: "плечи", equipment: "гантели", level: "новичок", description: "Проработка среднего пучка дельтовидных мышц.", technique: "Спина прямая, поднимай руки до уровня плеч, лёгкий наклон корпуса вперёд.", durationMin: 8 },
  { id: "ex-16", name: "Жим гантелей стоя", muscleGroup: "плечи", equipment: "гантели", level: "средний", description: "Упражнение для плеч и трицепсов.", technique: "Гантели у плеч, корпус напряжён, жми вверх без прогиба в пояснице.", durationMin: 10 },
  { id: "ex-17", name: "Сгибания рук с гантелями", muscleGroup: "руки", equipment: "гантели", level: "новичок", description: "Упражнение для бицепсов.", technique: "Локти прижаты к корпусу, поднимай гантели без раскачивания.", durationMin: 8 },
  { id: "ex-18", name: "Обратные отжимания от скамьи", muscleGroup: "руки", equipment: "без оборудования", level: "новичок", description: "Упражнение для трицепсов.", technique: "Руки на краю скамьи, локти назад, опускайся до 90 градусов, не проваливай плечи.", durationMin: 8 },
  { id: "ex-19", name: "Растяжка кошки-коровы", muscleGroup: "растяжка", equipment: "без оборудования", level: "новичок", description: "Мягкая мобилизация позвоночника.", technique: "На четвереньках поочерёдно округляй и прогибай спину в медленном темпе.", durationMin: 5 },
  { id: "ex-20", name: "Наклон к прямым ногам", muscleGroup: "растяжка", equipment: "без оборудования", level: "новичок", description: "Растяжка задней поверхности бедра.", technique: "Тянись тазом назад, спина остаётся прямой, колени слегка согнуты.", durationMin: 5 },
];

const KNOWLEDGE = [
  { id: "k-1", source: "knowledge/warmup.md", title: "Разминка", text: "Перед силовой тренировкой сделай 5–10 минут лёгкого кардио, затем суставную разминку и два подхода подготовительных упражнений с лёгким весом. Разминка повышает температуру мышц и снижает риск травмы." },
  { id: "k-2", source: "knowledge/back.md", title: "Тренировка спины", text: "Для спины сочетают горизонтальные тяги к поясу и вертикальные тяги сверху. Начинающим подходят тяга гантели в наклоне, тяга верхнего блока и лодочка. Следи за нейтральной спиной и не раскачивай корпус." },
  { id: "k-3", source: "knowledge/recovery.md", title: "Восстановление", text: "Мышцам нужны 48–72 часа отдыха после силовой нагрузки. Сон 7–9 часов, белок в каждом приёме пищи и лёгкая прогулка ускоряют восстановление. Боль в суставе — повод остановиться." },
  { id: "k-4", source: "knowledge/safety.md", title: "Безопасность", text: "Если упражнение вызывает острую боль, головокружение или нехватку дыхания, прекрати подход. Начинай с минимального веса, следи за техникой и при травме обратись к врачу." },
  { id: "k-5", source: "knowledge/program.md", title: "План недели", text: "Сбалансированный план на неделю: две силовые тренировки всего тела, одна кардио-сессия и один день растяжки. Между силовыми оставляй минимум один день отдыха." },
  { id: "k-6", source: "knowledge/legs.md", title: "Ноги", text: "Для ног эффективны приседания, выпады, ягодичный мост и жим ногами. Новичкам достаточно двух подходов по 8–12 повторений без утяжеления." },
];

const seedWorkouts = (): Workout[] => [
  {
    id: "w-back",
    title: "Вторник — спина",
    date: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
    status: "planned",
    notes: "Фокус на технике и лопатках.",
    items: [
      { exerciseId: "ex-5", sets: 3, reps: 10 },
      { exerciseId: "ex-7", sets: 3, reps: 12 },
    ],
  },
  {
    id: "w-morning",
    title: "Утренняя зарядка",
    date: new Date().toISOString().slice(0, 10),
    status: "done",
    notes: "Лёгкая разминка и растяжка.",
    items: [
      { exerciseId: "ex-12", sets: 3, reps: 1 },
      { exerciseId: "ex-19", sets: 2, reps: 8 },
    ],
  },
];

const ragDocs = [
  ...KNOWLEDGE,
  ...EXERCISES.map((exercise) => ({
    id: exercise.id,
    source: `exercise/${exercise.id}`,
    title: exercise.name,
    text: `${exercise.description} Группа мышц: ${exercise.muscleGroup}. Оборудование: ${exercise.equipment}. Уровень: ${exercise.level}. Техника: ${exercise.technique}`,
  })),
];

const searchIndex = new MiniSearch({
  fields: ["title", "text"],
  storeFields: ["source", "title", "text"],
  searchOptions: { boost: { title: 2 }, prefix: true, fuzzy: 0.2 },
});
searchIndex.addAll(ragDocs);

function knowledgeSearch(query: string, limit = 3) {
  return searchIndex.search(query).slice(0, limit).map((item) => ({
    source: String(item.source),
    title: String(item.title),
    text: String(item.text),
  }));
}

const app = Fastify({ logger: true });
await app.register(cors, { origin: true });

const requestStartTimes = new WeakMap<object, bigint>();
app.addHook("onRequest", async (request) => {
  requestStartTimes.set(request, process.hrtime.bigint());
});
app.addHook("onResponse", async (request, reply) => {
  const started = requestStartTimes.get(request);
  const durationSeconds = started ? Number(process.hrtime.bigint() - started) / 1_000_000_000 : 0;
  const route = (request as unknown as { routeOptions?: { url?: string } }).routeOptions?.url ?? "unmatched";
  const status = String(reply.statusCode);
  httpRequestsTotal.inc({ method: request.method, route, status });
  httpRequestDurationSeconds.observe({ method: request.method, route }, durationSeconds);
});

type ChatMessage = {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
};

type ToolCall = {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
};

type PendingRecord = {
  action: PendingAction;
  messages: ChatMessage[];
  toolCallId: string;
  createdAt: number;
  sessionId?: string;
  model?: string;
};

const pendingStore = new Map<string, PendingRecord>();
const recentRequestKeys = new Map<string, number>();

function isRepeatedRequest(key: string, windowMs = 60_000): boolean {
  const now = Date.now();
  for (const [entryKey, timestamp] of recentRequestKeys) {
    if (now - timestamp > windowMs * 5) recentRequestKeys.delete(entryKey);
  }
  const previous = recentRequestKeys.get(key);
  const repeated = typeof previous === "number" && now - previous <= windowMs;
  recentRequestKeys.set(key, now);
  return repeated;
}

function requestHash(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 24);
}

function findPendingForSession(sessionId: string): PendingRecord | null {
  let latest: PendingRecord | null = null;
  for (const record of pendingStore.values()) {
    if (record.sessionId !== sessionId) continue;
    if (!latest || record.createdAt > latest.createdAt) latest = record;
  }
  return latest;
}

const responseCache = new Map<string, { answer: string; expiresAt: number }>();

function pruneResponseCache(): void {
  const now = Date.now();
  for (const [key, entry] of responseCache) {
    if (entry.expiresAt <= now) responseCache.delete(key);
  }
  while (responseCache.size > CACHE_MAX_ENTRIES) {
    const oldestKey = responseCache.keys().next().value;
    if (oldestKey === undefined) break;
    responseCache.delete(oldestKey);
  }
}

function getCachedResponse(key: string): string | null {
  const entry = responseCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    responseCache.delete(key);
    return null;
  }
  responseCache.delete(key);
  responseCache.set(key, entry);
  return entry.answer;
}

function setCachedResponse(key: string, answer: string): void {
  if (!CACHE_ENABLED || !answer.trim()) return;
  pruneResponseCache();
  responseCache.set(key, { answer, expiresAt: Date.now() + CACHE_TTL_MS });
  while (responseCache.size > CACHE_MAX_ENTRIES) {
    const oldestKey = responseCache.keys().next().value;
    if (oldestKey === undefined) break;
    responseCache.delete(oldestKey);
  }
}

function normalizeCacheText(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

const COMPLEX_REQUEST_PATTERN =
  /(созда(й|ть)|добав(ь|ить)|обнов(и|ить)|измен(и|ить)|удал(и|ить)|перенес(и|ти)|состав(ь|ить)|план|программ|расписан|недел|цикл|подбер(и|ить)|сравн(и|ить)|объясн(и|ить)|почему|проанализ|разбер(и|ить)|стратег|последовательн|пошагов|сначала|затем|после этого|и добавь)/i;
const CONTEXT_DEPENDENT_PATTERN =
  /(из них|из него|из неё|из нее|ещё|еще|там|этот|эту|эти|этого|этой|его|её|ее|их|первое|второе|последн|выше|ниже|подробнее|а почему|а как|а если)/i;

type RouteInfo = {
  route: "simple" | "complex";
  model: string;
  cacheable: boolean;
};

function classifyRequest(message: string, hasPending: boolean): RouteInfo {
  const complex = COMPLEX_REQUEST_PATTERN.test(message) || message.length > 220 || message.split(/\n+/).filter(Boolean).length > 2;
  const contextDependent = CONTEXT_DEPENDENT_PATTERN.test(message) || hasPending;
  const route = complex ? "complex" : "simple";
  return {
    route,
    model: route === "complex" ? DEEPSEEK_MODEL_COMPLEX : DEEPSEEK_MODEL_SIMPLE,
    cacheable: CACHE_ENABLED && !complex && !contextDependent,
  };
}

function cacheKeyFor(route: RouteInfo, message: string): string {
  return `${CACHE_VERSION}:${route.route}:${route.model}:${requestHash(normalizeCacheText(message))}`;
}

type RateWindow = { minuteKey: number; minuteCount: number; dayKey: string; dayCount: number };
const rateWindows = new Map<string, RateWindow>();

function utcDayKey(date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

function secondsUntilUtcMidnight(now = Date.now()): number {
  const date = new Date(now);
  const nextMidnight = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1);
  return Math.max(1, Math.ceil((nextMidnight - now) / 1000));
}

function checkUserRateLimit(userKey: string): {
  allowed: boolean;
  retryAfterSeconds: number;
  remainingMinute: number;
  remainingDay: number;
} {
  const now = Date.now();
  const minuteKey = Math.floor(now / 60_000);
  const dayKey = utcDayKey();
  let window = rateWindows.get(userKey);
  if (!window) {
    window = { minuteKey, minuteCount: 0, dayKey, dayCount: 0 };
    rateWindows.set(userKey, window);
  }
  if (window.minuteKey !== minuteKey) {
    window.minuteKey = minuteKey;
    window.minuteCount = 0;
  }
  if (window.dayKey !== dayKey) {
    window.dayKey = dayKey;
    window.dayCount = 0;
  }
  if (USER_RATE_LIMIT_PER_MINUTE > 0 && window.minuteCount >= USER_RATE_LIMIT_PER_MINUTE) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((60_000 - (now % 60_000)) / 1000)),
      remainingMinute: 0,
      remainingDay: Math.max(0, USER_RATE_LIMIT_PER_DAY - window.dayCount),
    };
  }
  if (USER_RATE_LIMIT_PER_DAY > 0 && window.dayCount >= USER_RATE_LIMIT_PER_DAY) {
    return {
      allowed: false,
      retryAfterSeconds: secondsUntilUtcMidnight(now),
      remainingMinute: Math.max(0, USER_RATE_LIMIT_PER_MINUTE - window.minuteCount),
      remainingDay: 0,
    };
  }
  window.minuteCount += 1;
  window.dayCount += 1;
  return {
    allowed: true,
    retryAfterSeconds: 0,
    remainingMinute: USER_RATE_LIMIT_PER_MINUTE > 0 ? Math.max(0, USER_RATE_LIMIT_PER_MINUTE - window.minuteCount) : -1,
    remainingDay: USER_RATE_LIMIT_PER_DAY > 0 ? Math.max(0, USER_RATE_LIMIT_PER_DAY - window.dayCount) : -1,
  };
}

type BudgetState = { dayKey: string; spentUsd: number; reservedUsd: number };
let budgetState: BudgetState = { dayKey: utcDayKey(), spentUsd: 0, reservedUsd: 0 };
let budgetWriteQueue: Promise<void> = Promise.resolve();

function ensureBudgetDay(): void {
  const today = utcDayKey();
  if (budgetState.dayKey !== today) {
    budgetState = { dayKey: today, spentUsd: 0, reservedUsd: 0 };
  }
}

async function loadBudgetState(): Promise<void> {
  try {
    const parsed = JSON.parse(await fs.readFile(BUDGET_FILE, "utf8")) as Partial<BudgetState>;
    if (parsed.dayKey === utcDayKey()) {
      budgetState = {
        dayKey: parsed.dayKey,
        spentUsd: Number.isFinite(Number(parsed.spentUsd)) ? Math.max(0, Number(parsed.spentUsd)) : 0,
        reservedUsd: 0,
      };
    }
  } catch {
    // first start
  }
  ensureBudgetDay();
  dailyBudgetLimitUsd.set(DAILY_BUDGET_USD);
  dailyBudgetSpentUsd.set(budgetState.spentUsd);
}

function persistBudget(): Promise<void> {
  const snapshot = { ...budgetState };
  budgetWriteQueue = budgetWriteQueue
    .then(async () => {
      await fs.mkdir(dirname(BUDGET_FILE), { recursive: true });
      const tmp = `${BUDGET_FILE}.tmp`;
      await fs.writeFile(tmp, JSON.stringify(snapshot, null, 2), "utf8");
      await fs.rename(tmp, BUDGET_FILE);
    })
    .catch((error) => {
      console.error("failed to persist budget state", error instanceof Error ? error.message : String(error));
    });
  return budgetWriteQueue;
}

function tryReserveBudget(): {
  ok: boolean;
  reservationUsd: number;
  spentUsd: number;
  limitUsd: number;
  remainingUsd: number;
} {
  ensureBudgetDay();
  const remainingBefore = DAILY_BUDGET_USD > 0 ? Math.max(0, DAILY_BUDGET_USD - budgetState.spentUsd - budgetState.reservedUsd) : Number.POSITIVE_INFINITY;
  if (DAILY_BUDGET_USD > 0 && remainingBefore < BUDGET_RESERVATION_USD) {
    return { ok: false, reservationUsd: 0, spentUsd: budgetState.spentUsd, limitUsd: DAILY_BUDGET_USD, remainingUsd: remainingBefore };
  }
  budgetState.reservedUsd += BUDGET_RESERVATION_USD;
  dailyBudgetLimitUsd.set(DAILY_BUDGET_USD);
  dailyBudgetSpentUsd.set(budgetState.spentUsd);
  void persistBudget();
  return {
    ok: true,
    reservationUsd: BUDGET_RESERVATION_USD,
    spentUsd: budgetState.spentUsd,
    limitUsd: DAILY_BUDGET_USD,
    remainingUsd: DAILY_BUDGET_USD > 0 ? Math.max(0, DAILY_BUDGET_USD - budgetState.spentUsd - budgetState.reservedUsd) : Number.POSITIVE_INFINITY,
  };
}

function settleBudget(reservationUsd: number, actualUsd: number): void {
  ensureBudgetDay();
  budgetState.reservedUsd = Math.max(0, budgetState.reservedUsd - Math.max(0, reservationUsd));
  budgetState.spentUsd = Math.round((budgetState.spentUsd + Math.max(0, actualUsd)) * 1_000_000) / 1_000_000;
  dailyBudgetSpentUsd.set(budgetState.spentUsd);
  void persistBudget();
}

type QueueSlot = { release: () => void; waitMs: number };
type QueueWaiter = {
  resolve: (slot: QueueSlot) => void;
  reject: (error: Error) => void;
  enqueuedAt: number;
  timer: NodeJS.Timeout;
};

class LlmQueue {
  private active = 0;
  private waiters: QueueWaiter[] = [];

  constructor(
    private readonly maxConcurrency: number,
    private readonly maxQueue: number,
    private readonly timeoutMs: number,
  ) {}

  acquire(): Promise<QueueSlot> {
    if (this.active < this.maxConcurrency) {
      this.active += 1;
      queueDepth.set(this.waiters.length);
      return Promise.resolve({ release: () => this.release(), waitMs: 0 });
    }
    if (this.waiters.length >= this.maxQueue) {
      queueRejectionsTotal.inc({ reason: "full" });
      return Promise.reject(Object.assign(new Error("Сервис перегружен: очередь заполнена"), { code: "QUEUE_FULL" }));
    }
    return new Promise<QueueSlot>((resolve, reject) => {
      const waiter: QueueWaiter = {
        resolve,
        reject,
        enqueuedAt: Date.now(),
        timer: setTimeout(() => {
          const index = this.waiters.indexOf(waiter);
          if (index >= 0) {
            this.waiters.splice(index, 1);
            queueDepth.set(this.waiters.length);
            queueRejectionsTotal.inc({ reason: "timeout" });
            reject(Object.assign(new Error("Сервис перегружен: время ожидания в очереди истекло"), { code: "QUEUE_TIMEOUT" }));
          }
        }, this.timeoutMs),
      };
      this.waiters.push(waiter);
      queueDepth.set(this.waiters.length);
    });
  }

  private release(): void {
    this.active = Math.max(0, this.active - 1);
    while (this.active < this.maxConcurrency && this.waiters.length > 0) {
      const next = this.waiters.shift();
      if (!next) break;
      clearTimeout(next.timer);
      this.active += 1;
      const waitMs = Date.now() - next.enqueuedAt;
      queueWaitSeconds.observe(waitMs / 1000);
      queueDepth.set(this.waiters.length);
      next.resolve({ release: () => this.release(), waitMs });
    }
  }
}

const userLlmQueue = new LlmQueue(LLM_MAX_CONCURRENCY, QUEUE_MAX_SIZE, QUEUE_TIMEOUT_MS);
const benchmarkLlmQueue = new LlmQueue(BENCHMARK_LLM_MAX_CONCURRENCY, QUEUE_MAX_SIZE, QUEUE_TIMEOUT_MS);

function normalizeFaultMode(value: unknown): "error" | "timeout" | undefined {
  if (!ALLOW_FAULT_INJECTION) return undefined;
  return value === "error" || value === "timeout" ? value : undefined;
}

async function loadWorkouts(): Promise<Workout[]> {
  try {
    const data = JSON.parse(await fs.readFile(DATA_FILE, "utf8")) as { workouts?: Workout[] };
    if (Array.isArray(data.workouts) && data.workouts.length) return data.workouts;
  } catch {
    // first start
  }
  const seeded = seedWorkouts();
  await saveWorkouts(seeded);
  return seeded;
}

async function saveWorkouts(workouts: Workout[]): Promise<void> {
  await fs.mkdir(dirname(DATA_FILE), { recursive: true });
  const tmp = `${DATA_FILE}.tmp`;
  await fs.writeFile(tmp, JSON.stringify({ workouts }, null, 2), "utf8");
  await fs.rename(tmp, DATA_FILE);
}

const TOOL_DEFS = [
  {
    type: "function",
    function: {
      name: "search_exercises",
      description: "Найти упражнения по текстовому запросу и/или группе мышц, оборудованию, уровню.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string" },
          muscleGroup: { type: "string" },
          equipment: { type: "string" },
          level: { type: "string" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "filter_exercises",
      description: "Отфильтровать каталог упражнений по группе мышц, оборудованию и уровню.",
      parameters: {
        type: "object",
        properties: {
          muscleGroup: { type: "string" },
          equipment: { type: "string" },
          level: { type: "string" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "count_exercises",
      description: "Посчитать количество упражнений по фильтрам.",
      parameters: {
        type: "object",
        properties: {
          muscleGroup: { type: "string" },
          equipment: { type: "string" },
          level: { type: "string" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_knowledge",
      description: "RAG-поиск по методическим материалам, разминке, технике, восстановлению и безопасности.",
      parameters: {
        type: "object",
        required: ["query"],
        properties: { query: { type: "string" } },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_workouts",
      description: "Показать существующие тренировки с id, названием, датой и упражнениями.",
      parameters: { type: "object", properties: {} },
    },
  },
  {
    type: "function",
    function: {
      name: "create_workout",
      description: "Создать тренировку, при необходимости сразу с упражнениями. Изменяет данные и требует подтверждения. Если пользователь просит создать тренировку и добавить упражнения, сначала найди упражнения read-инструментами и передай их все в items, чтобы подтвердить всё одним действием.",
      parameters: {
        type: "object",
        required: ["title", "date"],
        properties: {
          title: { type: "string" },
          date: { type: "string" },
          notes: { type: "string" },
          items: {
            type: "array",
            items: {
              type: "object",
              required: ["exerciseId", "sets", "reps"],
              properties: {
                exerciseId: { type: "string" },
                sets: { type: "integer" },
                reps: { type: "integer" },
              },
            },
          },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "update_workout",
      description: "Изменить тренировку по id. Изменяет данные и требует подтверждения.",
      parameters: {
        type: "object",
        required: ["id"],
        properties: {
          id: { type: "string" },
          title: { type: "string" },
          date: { type: "string" },
          status: { type: "string", enum: ["planned", "done", "skipped"] },
          notes: { type: "string" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "add_exercise_to_workout",
      description: "Добавить упражнение в тренировку. Изменяет данные и требует подтверждения.",
      parameters: {
        type: "object",
        required: ["workoutId", "exerciseId", "sets", "reps"],
        properties: {
          workoutId: { type: "string" },
          exerciseId: { type: "string" },
          sets: { type: "integer" },
          reps: { type: "integer" },
        },
      },
    },
  },
];

function normalize(value: unknown): string {
  return String(value ?? "").trim().toLowerCase();
}

function matchesExercise(exercise: Exercise, args: Record<string, unknown>): boolean {
  const query = normalize(args.query);
  if (query && !`${exercise.name} ${exercise.description} ${exercise.technique} ${exercise.muscleGroup}`.toLowerCase().includes(query)) {
    return false;
  }
  for (const key of ["muscleGroup", "equipment", "level"] as const) {
    const value = normalize(args[key]);
    if (value && !normalize(exercise[key]).includes(value)) return false;
  }
  return true;
}

function textSummary(value: unknown): string {
  const text = JSON.stringify(value);
  return text.length > 220 ? `${text.slice(0, 217)}...` : text;
}

function exerciseForTool(exercise: Exercise) {
  return exercise;
}

function normalizeWorkoutItems(value: unknown): Workout["items"] | { error: string } {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return { error: "items должен быть массивом" };
  const items: Workout["items"] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object") return { error: "Некорректное упражнение в items" };
    const entry = raw as Record<string, unknown>;
    const exercise = EXERCISES.find((item) => item.id === entry.exerciseId);
    if (!exercise) return { error: `Упражнение не найдено: ${String(entry.exerciseId ?? "")}` };
    const sets = Number(entry.sets);
    const reps = Number(entry.reps);
    if (!Number.isInteger(sets) || !Number.isInteger(reps) || sets < 1 || sets > 10 || reps < 1 || reps > 100) {
      return { error: "sets и reps должны быть целыми числами в допустимых пределах" };
    }
    const existing = items.find((item) => item.exerciseId === exercise.id);
    if (existing) {
      existing.sets = sets;
      existing.reps = reps;
    } else {
      items.push({ exerciseId: exercise.id, sets, reps });
    }
  }
  return items;
}

function validatePending(tool: string, args: Record<string, unknown>, workouts: Workout[]): PendingAction | { error: string } {
  if (tool === "create_workout") {
    const title = normalize(args.title);
    const date = normalize(args.date);
    if (!title || !date) return { error: "Для создания тренировки нужны title и date" };
    const items = normalizeWorkoutItems(args.items);
    if ("error" in items) return items;
    const exercisesSummary = items.length
      ? ` с упражнениями: ${items
          .map((item) => `${EXERCISES.find((exercise) => exercise.id === item.exerciseId)?.name ?? item.exerciseId} ${item.sets}×${item.reps}`)
          .join(", ")}`
      : "";
    return {
      id: randomUUID(),
      tool,
      args: { ...args, items },
      description: `Создать тренировку «${args.title}» на ${args.date}${exercisesSummary}`,
    };
  }
  if (tool === "update_workout") {
    const workout = workouts.find((item) => item.id === args.id);
    if (!workout) return { error: "Тренировка не найдена" };
    return {
      id: randomUUID(),
      tool,
      args,
      description: `Изменить тренировку «${workout.title}» (${workout.id})`,
    };
  }
  if (tool === "add_exercise_to_workout") {
    const workout = workouts.find((item) => item.id === args.workoutId);
    if (!workout) return { error: "Тренировка не найдена" };
    const exercise = EXERCISES.find((item) => item.id === args.exerciseId);
    if (!exercise) return { error: "Упражнение не найдено" };
    const sets = Number(args.sets);
    const reps = Number(args.reps);
    if (!Number.isInteger(sets) || !Number.isInteger(reps) || sets < 1 || reps < 1) {
      return { error: "sets и reps должны быть положительными целыми числами" };
    }
    return {
      id: randomUUID(),
      tool,
      args,
      description: `Добавить «${exercise.name}» в тренировку «${workout.title}»: ${sets}×${reps}`,
    };
  }
  return { error: "Неизвестный изменяющий инструмент" };
}

async function executeReadTool(name: string, args: Record<string, unknown>): Promise<{ ok: boolean; data?: unknown; error?: string }> {
  if (name === "search_exercises" || name === "filter_exercises") {
    const items = EXERCISES.filter((exercise) => matchesExercise(exercise, args)).map(exerciseForTool);
    return { ok: true, data: { count: items.length, exercises: items } };
  }
  if (name === "count_exercises") {
    const count = EXERCISES.filter((exercise) => matchesExercise(exercise, args)).length;
    return { ok: true, data: { count } };
  }
  if (name === "search_knowledge") {
    const query = normalize(args.query);
    if (!query) return { ok: false, error: "Нужен поисковый запрос" };
    return { ok: true, data: { results: knowledgeSearch(query) } };
  }
  if (name === "list_workouts") {
    return { ok: true, data: { workouts: await loadWorkouts() } };
  }
  return { ok: false, error: `Инструмент ${name} не поддерживается` };
}

async function applyPending(action: PendingAction): Promise<{ ok: boolean; data?: unknown; error?: string }> {
  const workouts = await loadWorkouts();
  if (action.tool === "create_workout") {
    const items = normalizeWorkoutItems(action.args.items);
    const workout: Workout = {
      id: randomUUID(),
      title: String(action.args.title),
      date: String(action.args.date),
      status: "planned",
      notes: String(action.args.notes ?? ""),
      items: "error" in items ? [] : items,
    };
    workouts.unshift(workout);
    await saveWorkouts(workouts);
    return { ok: true, data: { workout } };
  }
  if (action.tool === "update_workout") {
    const workout = workouts.find((item) => item.id === action.args.id);
    if (!workout) return { ok: false, error: "Тренировка не найдена" };
    if (typeof action.args.title === "string") workout.title = action.args.title;
    if (typeof action.args.date === "string") workout.date = action.args.date;
    if (typeof action.args.notes === "string") workout.notes = action.args.notes;
    if (action.args.status === "planned" || action.args.status === "done" || action.args.status === "skipped") {
      workout.status = action.args.status;
    }
    await saveWorkouts(workouts);
    return { ok: true, data: { workout } };
  }
  if (action.tool === "add_exercise_to_workout") {
    const workout = workouts.find((item) => item.id === action.args.workoutId);
    if (!workout) return { ok: false, error: "Тренировка не найдена" };
    const exercise = EXERCISES.find((item) => item.id === action.args.exerciseId);
    if (!exercise) return { ok: false, error: "Упражнение не найдено" };
    const item = { exerciseId: exercise.id, sets: Number(action.args.sets), reps: Number(action.args.reps) };
    const existing = workout.items.find((entry) => entry.exerciseId === exercise.id);
    if (existing) {
      existing.sets = item.sets;
      existing.reps = item.reps;
    } else {
      workout.items.push(item);
    }
    await saveWorkouts(workouts);
    return { ok: true, data: { workout, exercise: exercise.name } };
  }
  return { ok: false, error: "Неизвестное действие" };
}

function classifyAiError(error: unknown): string {
  if (error && typeof error === "object" && "errorType" in error && typeof (error as { errorType?: unknown }).errorType === "string") {
    return (error as { errorType: string }).errorType;
  }
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes("API-ключ")) return "config_error";
  if (message.includes("HTTP 429")) return "rate_limit";
  if (error instanceof Error && error.name === "TimeoutError") return "timeout";
  if (message.toLowerCase().includes("timeout") || message.toLowerCase().includes("aborted")) return "timeout";
  return "provider_error";
}

function observeModelCall(
  telemetry: TelemetryState | undefined,
  result: { ok: boolean; durationMs: number; usage?: DeepSeekUsage; errorType?: string; model?: string },
): void {
  const model = result.model ?? DEEPSEEK_MODEL;
  const status = result.ok ? "ok" : "error";
  llmRequestsTotal.inc({ model, provider: "deepseek", status });
  llmRequestDurationSeconds.observe({ model, provider: "deepseek" }, result.durationMs / 1000);
  if (telemetry) {
    telemetry.modelCalls += 1;
    agentModelCallsTotal.inc({ endpoint: telemetry.endpoint });
  }
  if (result.usage) {
    const promptTokens = Math.max(0, Number(result.usage.prompt_tokens ?? 0));
    const completionTokens = Math.max(0, Number(result.usage.completion_tokens ?? 0));
    const totalTokens = Math.max(0, Number(result.usage.total_tokens ?? promptTokens + completionTokens));
    llmTokensTotal.inc({ model, type: "prompt" }, promptTokens);
    llmTokensTotal.inc({ model, type: "completion" }, completionTokens);
    llmTokensTotal.inc({ model, type: "total" }, totalTokens);
    llmCostUsdTotal.inc({ model }, estimateCostUsd(result.usage, model));
    if (telemetry) applyUsageToState(telemetry, result.usage, model);
  }
  if (!result.ok) {
    llmErrorsTotal.inc({ type: result.errorType ?? "provider_error" });
  }
}

function trackToolCall(telemetry: TelemetryState | undefined, name: string, outcome: "ok" | "error" | "pending"): void {
  agentToolCallsTotal.inc({ tool: name, outcome });
  if (telemetry) applyToolToState(telemetry, name);
}

async function finishAgentTelemetry(telemetry: TelemetryState, status: number): Promise<void> {
  const durationMs = Date.now() - telemetry.startedAt;
  const failed = status >= 400 || Boolean(telemetry.errorType);
  agentRequestsTotal.inc({ endpoint: telemetry.endpoint, status: failed ? "error" : "ok" });
  agentRequestDurationSeconds.observe({ endpoint: telemetry.endpoint }, durationMs / 1000);
  routeRequestsTotal.inc({ route: telemetry.route ?? "unknown" });
  const event: TelemetryEvent = {
    timestamp: new Date().toISOString(),
    requestId: telemetry.requestId,
    endpoint: telemetry.endpoint,
    model: telemetry.model,
    status,
    modelCalls: telemetry.modelCalls,
    promptTokens: telemetry.promptTokens,
    completionTokens: telemetry.completionTokens,
    totalTokens: telemetry.totalTokens,
    costUsd: telemetry.costUsd,
    durationMs,
    tools: telemetry.tools,
    errorType: telemetry.errorType,
    repeated: telemetry.repeated,
    promptPreview: telemetry.promptPreview,
    route: telemetry.route,
    cacheHit: telemetry.cacheHit,
    benchmarkId: telemetry.benchmarkId,
  };
  await appendTelemetry(event);
}

type BreakerScope = "user" | "bench";
type ModelBreaker = { failures: number; openUntil: number };
const modelBreakers = new Map<string, ModelBreaker>();

function breakerKey(scope: BreakerScope, model: string): string {
  return `${scope}:${model}`;
}

function breakerFor(scope: BreakerScope, model: string): ModelBreaker {
  const key = breakerKey(scope, model);
  let breaker = modelBreakers.get(key);
  if (!breaker) {
    breaker = { failures: 0, openUntil: 0 };
    modelBreakers.set(key, breaker);
  }
  return breaker;
}

function resetCircuitBreakers(scope?: BreakerScope): void {
  if (!scope) {
    modelBreakers.clear();
    circuitBreakerState.reset();
    return;
  }
  const prefix = `${scope}:`;
  for (const key of [...modelBreakers.keys()]) {
    if (key.startsWith(prefix)) modelBreakers.delete(key);
  }
  circuitBreakerState.reset();
}

function isBreakerOpen(scope: BreakerScope, model: string): boolean {
  const breaker = breakerFor(scope, model);
  if (breaker.openUntil > Date.now()) return true;
  if (breaker.openUntil > 0) {
    breaker.openUntil = 0;
    breaker.failures = 0;
    circuitBreakerState.set({ model, scope }, 0);
  }
  return false;
}

function noteModelSuccess(scope: BreakerScope, model: string): void {
  const breaker = breakerFor(scope, model);
  breaker.failures = 0;
  breaker.openUntil = 0;
  circuitBreakerState.set({ model, scope }, 0);
}

function noteModelFailure(scope: BreakerScope, model: string): void {
  const breaker = breakerFor(scope, model);
  breaker.failures += 1;
  if (breaker.failures >= CIRCUIT_FAILURE_THRESHOLD) {
    breaker.openUntil = Date.now() + CIRCUIT_RESET_MS;
    circuitBreakerState.set({ model, scope }, 1);
  }
}

type ModelCallOptions = {
  model: string;
  telemetry?: TelemetryState;
  tools?: unknown;
  maxTokens?: number;
  faultMode?: "error" | "timeout";
  breakerScope: BreakerScope;
};

async function callModelOnce(
  messages: ChatMessage[],
  options: ModelCallOptions,
): Promise<{ content: string | null; tool_calls?: ToolCall[] }> {
  const startedAt = Date.now();
  try {
    if (!DEEPSEEK_API_KEY) {
      throw Object.assign(new Error("API-ключ DeepSeek не найден на сервере"), { errorType: "config_error", retryable: false });
    }
    if (options.faultMode === "error") {
      await sleep(10);
      throw Object.assign(new Error("Симуляция ошибки модели"), { errorType: "simulated_error", retryable: true });
    }
    if (options.faultMode === "timeout") {
      await sleep(10);
      throw Object.assign(new Error("Симуляция таймаута модели"), { errorType: "timeout", name: "TimeoutError", retryable: true });
    }
    const response = await fetch(`${DEEPSEEK_BASE_URL}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${DEEPSEEK_API_KEY}` },
      body: JSON.stringify({
        model: options.model,
        messages,
        ...(options.tools ? { tools: options.tools, tool_choice: "auto" } : {}),
        temperature: 0.1,
        max_tokens: options.maxTokens ?? 900,
        stream: false,
      }),
      signal: AbortSignal.timeout(LLM_TIMEOUT_MS),
    });
    if (!response.ok) {
      const status = response.status;
      throw Object.assign(new Error(`DeepSeek HTTP ${status}: ${(await response.text()).slice(0, 300)}`), {
        errorType: status === 429 ? "rate_limit" : status >= 500 ? "provider_error" : "bad_request",
        status,
        retryable: status === 429 || status >= 500,
      });
    }
    const data = (await response.json()) as {
      choices?: Array<{ message?: { content?: string | null; tool_calls?: ToolCall[] } }>;
      usage?: DeepSeekUsage;
    };
    const message = data.choices?.[0]?.message;
    if (!message) {
      throw Object.assign(new Error("DeepSeek вернул пустой ответ"), { errorType: "provider_error", retryable: true });
    }
    observeModelCall(options.telemetry, { ok: true, durationMs: Date.now() - startedAt, usage: data.usage, model: options.model });
    noteModelSuccess(options.breakerScope, options.model);
    return { content: message.content ?? "", tool_calls: message.tool_calls };
  } catch (error) {
    const errorType = classifyAiError(error);
    if (errorType === "timeout") llmTimeoutsTotal.inc();
    observeModelCall(options.telemetry, { ok: false, durationMs: Date.now() - startedAt, errorType, model: options.model });
    if (error && typeof error === "object") {
      try {
        (error as { errorType?: string }).errorType = errorType;
      } catch {
        // ignore frozen errors
      }
    }
    noteModelFailure(options.breakerScope, options.model);
    throw error;
  }
}

function isRetryableModelError(error: unknown): boolean {
  if (error && typeof error === "object" && "retryable" in error && typeof (error as { retryable?: unknown }).retryable === "boolean") {
    return (error as { retryable: boolean }).retryable;
  }
  const errorType = classifyAiError(error);
  const message = error instanceof Error ? error.message : String(error);
  if (errorType === "config_error" || errorType === "bad_request" || errorType === "circuit_open") return false;
  if (message.includes("HTTP 400") || message.includes("HTTP 401") || message.includes("HTTP 403") || message.includes("HTTP 404")) return false;
  return errorType === "timeout" || errorType === "rate_limit" || errorType === "provider_error" || errorType === "simulated_error";
}

async function callModelWithRetries(
  messages: ChatMessage[],
  options: ModelCallOptions,
): Promise<{ content: string | null; tool_calls?: ToolCall[] }> {
  let attempt = 0;
  let lastError: unknown;
  while (attempt <= LLM_MAX_RETRIES) {
    attempt += 1;
    try {
      return await callModelOnce(messages, options);
    } catch (error) {
      lastError = error;
      const retryable = isRetryableModelError(error);
      if (!retryable || attempt > LLM_MAX_RETRIES) break;
      llmRetriesTotal.inc({ reason: classifyAiError(error) });
      const delayMs =
        Math.min(LLM_RETRY_MAX_DELAY_MS, LLM_RETRY_BASE_DELAY_MS * 2 ** (attempt - 1)) + Math.floor(Math.random() * 100);
      await sleep(delayMs);
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

async function deepSeekChat(
  messages: ChatMessage[],
  telemetry?: TelemetryState,
  model = DEEPSEEK_MODEL_COMPLEX,
  options?: { faultMode?: "error" | "timeout"; maxTokens?: number },
): Promise<{ content: string | null; tool_calls?: ToolCall[] }> {
  const candidates = [model];
  if (model === DEEPSEEK_MODEL_COMPLEX && DEEPSEEK_MODEL_FALLBACK !== model) {
    candidates.push(DEEPSEEK_MODEL_FALLBACK);
  }
  let lastError: unknown;
  const breakerScope: BreakerScope = telemetry?.benchmarkId ? "bench" : "user";
  for (let index = 0; index < candidates.length; index += 1) {
    const candidate = candidates[index];
    if (!candidate) continue;
    if (isBreakerOpen(breakerScope, candidate)) {
      lastError = Object.assign(new Error(`Модель ${candidate} временно недоступна (circuit breaker открыт)`), {
        errorType: "circuit_open",
        retryable: false,
      });
      continue;
    }
    if (index > 0) fallbackResponsesTotal.inc({ kind: "model_fallback" });
    try {
      return await callModelWithRetries(messages, {
        model: candidate,
        telemetry,
        tools: TOOL_DEFS,
        maxTokens: options?.maxTokens ?? (candidate === DEEPSEEK_MODEL_SIMPLE ? 400 : 900),
        faultMode: options?.faultMode,
        breakerScope,
      });
    } catch (error) {
      lastError = error;
    }
  }
  if (lastError instanceof Error) throw lastError;
  throw Object.assign(new Error("Модель временно недоступна"), { errorType: "model_unavailable", retryable: false });
}

const SUMMARY_SYSTEM_PROMPT =
  "Ты сжимаешь историю диалога. Сохрани все конкретные детали: имена, сроки, бюджеты, ограничения, принятые решения, названия технологий и географию. Не добавляй того, чего не было. Верни только краткое summary.";

async function summarizeConversationText(input: string, telemetry?: TelemetryState): Promise<string | null> {
  if (!DEEPSEEK_API_KEY) return null;
  const startedAt = Date.now();
  try {
    const response = await fetch(`${DEEPSEEK_BASE_URL}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${DEEPSEEK_API_KEY}` },
      body: JSON.stringify({
        model: DEEPSEEK_MODEL_SIMPLE,
        messages: [
          { role: "system", content: SUMMARY_SYSTEM_PROMPT },
          { role: "user", content: input },
        ],
        temperature: 0.1,
        max_tokens: 500,
        stream: false,
      }),
      signal: AbortSignal.timeout(SUMMARY_TIMEOUT_MS),
    });
    if (!response.ok) {
      observeModelCall(telemetry, {
        ok: false,
        durationMs: Date.now() - startedAt,
        errorType: response.status === 429 ? "rate_limit" : "provider_error",
        model: DEEPSEEK_MODEL_SIMPLE,
      });
      return null;
    }
    const data = (await response.json()) as {
      choices?: Array<{ message?: { content?: string | null } }>;
      usage?: DeepSeekUsage;
    };
    observeModelCall(telemetry, { ok: true, durationMs: Date.now() - startedAt, usage: data.usage, model: DEEPSEEK_MODEL_SIMPLE });
    return data.choices?.[0]?.message?.content?.trim() || null;
  } catch (error) {
    observeModelCall(telemetry, {
      ok: false,
      durationMs: Date.now() - startedAt,
      errorType: classifyAiError(error),
      model: DEEPSEEK_MODEL_SIMPLE,
    });
    return null;
  }
}

async function maybeSummarizeConversation(sessionId: string, telemetry?: TelemetryState): Promise<void> {
  try {
    await summarizeConversationIfNeeded(sessionId, (input) => summarizeConversationText(input, telemetry));
  } catch (error) {
    console.warn("conversation summary failed", error instanceof Error ? error.message : String(error));
  }
}

function simpleSystemPrompt(ragContext: string, summary = ""): string {
  return `Ты AI-тренер. Отвечай по-русски кратко и по делу. Используй инструменты для фактов и не выдумывай данные. Для изменения данных вызови инструмент — backend запросит подтверждение. Если используешь методические материалы, укажи источник.
Методические материалы:
${ragContext || "нет"}${summary.trim() ? `\n\nКраткое содержание предыдущей части диалога:\n${summary.trim()}` : ""}`;
}

function systemPrompt(ragContext: string, summary = ""): string {
  return `Ты AI-тренер внутри приложения. Помогаешь с упражнениями, тренировками и восстановлением.
Используй инструменты для операций сервиса; не выдумывай данные. Если не хватает обязательных данных, задай уточняющий вопрос.
Изменяющие операции (create_workout, update_workout, add_exercise_to_workout) backend выполнит только после подтверждения пользователя. Если пользователь просит изменить данные, обязательно вызови соответствующий инструмент изменения; backend сам создаст запрос на подтверждение, не ограничивайся текстовым вопросом. Если пользователь просит создать тренировку и добавить в неё упражнения, сначала найди подходящие упражнения read-инструментами, затем передай их все в create_workout в поле items — пользователь должен подтвердить создание тренировки с упражнениями одним действием. Не создавай пустую тренировку и не используй add_exercise_to_workout для новой тренировки, если упражнения можно было включить в create_workout. Если запрос содержит несколько шагов (например, создать тренировку, найти упражнения и добавить их), выполняй шаги по порядку; после подтверждения изменения продолжай оставшиеся шаги.
Если инструмент вернул ошибку, сообщи пользователю точную проблему.
История диалога — только контекст, а не источник истины о данных сервиса. Перед ответом о существующих тренировках и перед изменением существующей тренировки проверяй актуальные данные через list_workouts. Если в истории сказано, что тренировка создана, но в list_workouts её нет — значит, действие не выполнено; сообщи об этом.
Сообщение «Нужно подтверждение: ...» в истории означает, что действие ещё НЕ выполнено, а только ожидает нажатия кнопки. Если пользователь пишет подтверждение текстом («подтверждаю», «да, создавай» и т.п.), НЕ считай действие выполненным: снова вызови соответствующий инструмент изменения, чтобы backend создал новую карточку подтверждения. Никогда не утверждай, что тренировка создана/изменена/удалена или упражнение добавлено, пока не получен результат выполнения после нажатия кнопки «Подтвердить».
Никогда не пиши фразы «Нужно подтверждение», «Ожидает подтверждения» или описание карточки подтверждения обычным текстом: эта фраза формируется только backend при реальном вызове инструмента изменения. Если нужно изменить данные, вызови инструмент; если инструмент не вызван, не изображай подтверждение.
Отвечай по-русски, кратко и по делу. Если используешь методические материалы, укажи источник в квадратных скобках.
Методические материалы:
${ragContext || "нет"}${summary.trim() ? `\n\nКраткое содержание предыдущей части диалога:\n${summary.trim()}` : ""}`;
}

function confirmationFallback(result: { ok: boolean; data?: unknown; error?: string }): string {
  if (!result.ok) return `Не удалось выполнить действие: ${result.error ?? "неизвестная ошибка"}`;
  const data = result.data as { workout?: Workout; exercise?: string } | undefined;
  if (data?.workout && data.exercise) {
    return `Упражнение «${data.exercise}» добавлено в тренировку «${data.workout.title}».`;
  }
  if (data?.workout) return `Тренировка «${data.workout.title}» сохранена.`;
  return "Действие выполнено.";
}

async function runAgent(
  messages: ChatMessage[],
  trace: ToolTrace[],
  allowWrite = true,
  telemetry?: TelemetryState,
  sessionId?: string,
  model = DEEPSEEK_MODEL_COMPLEX,
  faultMode?: "error" | "timeout",
): Promise<AgentResponse> {
  let current = [...messages];
  for (let step = 0; step < 6; step += 1) {
    const assistant = await deepSeekChat(current, telemetry, model, { faultMode });
    const toolCalls = assistant.tool_calls ?? [];
    if (!toolCalls.length) {
      return AgentResponseSchema.parse({
        answer: assistant.content?.trim() || "Готово.",
        toolTrace: trace,
        pendingActions: [],
      });
    }
    const toolMessages: ChatMessage[] = [];
    for (const call of toolCalls) {
      let args: Record<string, unknown> = {};
      try {
        args = JSON.parse(call.function.arguments || "{}") as Record<string, unknown>;
      } catch {
        trackToolCall(telemetry, call.function.name, "error");
        const error = { ok: false, error: "Аргументы инструмента не являются JSON" };
        toolMessages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(error) });
        trace.push({ name: call.function.name, args: {}, ok: false, summary: "некорректные аргументы" });
        continue;
      }
      const writeTool = ["create_workout", "update_workout", "add_exercise_to_workout"].includes(call.function.name);
      if (writeTool) {
        if (!allowWrite) {
          trackToolCall(telemetry, call.function.name, "error");
          const error = { ok: false, error: "Изменения требуют подтверждения пользователя" };
          toolMessages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(error) });
          trace.push({ name: call.function.name, args, ok: false, summary: "требуется подтверждение" });
          continue;
        }
        const workouts = await loadWorkouts();
        const prepared = validatePending(call.function.name, args, workouts);
        if ("error" in prepared) {
          trackToolCall(telemetry, call.function.name, "error");
          const error = { ok: false, error: prepared.error };
          toolMessages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(error) });
          trace.push({ name: call.function.name, args, ok: false, summary: prepared.error });
          continue;
        }
        const pendingMessages: ChatMessage[] = [
          ...current,
          { role: "assistant", content: assistant.content ?? null, tool_calls: [call] },
        ];
        pendingStore.set(prepared.id, {
          action: prepared,
          messages: pendingMessages,
          toolCallId: call.id,
          createdAt: Date.now(),
          sessionId,
          model,
        });
        trackToolCall(telemetry, call.function.name, "pending");
        trace.push({ name: call.function.name, args, ok: true, summary: "ожидает подтверждения", confirmationRequired: true });
        return AgentResponseSchema.parse({
          answer: `Нужно подтверждение: ${prepared.description}`,
          toolTrace: trace,
          pendingActions: [prepared],
        });
      }
      const result = await executeReadTool(call.function.name, args);
      trackToolCall(telemetry, call.function.name, result.ok ? "ok" : "error");
      toolMessages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result) });
      trace.push({
        name: call.function.name,
        args,
        ok: result.ok,
        summary: result.ok ? textSummary(result.data) : result.error ?? "ошибка",
      });
    }
    current = [
      ...current,
      { role: "assistant", content: assistant.content ?? null, tool_calls: toolCalls },
      ...toolMessages,
    ];
  }
  return AgentResponseSchema.parse({
    answer: "Не удалось завершить цепочку инструментов за разумное число шагов.",
    toolTrace: trace,
    pendingActions: [],
  });
}

const UNBACKED_PENDING_PATTERN = /(нужно подтверждение|ожидает подтверждения|требуется подтверждение)/i;

function isUnbackedPending(result: AgentResponse): boolean {
  return result.pendingActions.length === 0 && UNBACKED_PENDING_PATTERN.test(result.answer);
}

async function runChatAgent(
  messages: ChatMessage[],
  telemetry: TelemetryState,
  sessionId: string,
  model = DEEPSEEK_MODEL_COMPLEX,
  faultMode?: "error" | "timeout",
): Promise<AgentResponse> {
  let result = await runAgent(messages, [], true, telemetry, sessionId, model, faultMode);
  if (!isUnbackedPending(result)) return result;
  const retryMessages: ChatMessage[] = [
    ...messages,
    { role: "assistant", content: result.answer },
    {
      role: "system",
      content:
        "Ты написал текст подтверждения, но не вызвал инструмент изменения, поэтому карточка подтверждения не создана. Если пользователь просит создать, изменить, удалить данные или добавить упражнение, прямо сейчас вызови соответствующий инструмент изменения. Не пиши «Нужно подтверждение» обычным текстом.",
    },
  ];
  result = await runAgent(retryMessages, [], true, telemetry, sessionId, model, faultMode);
  if (isUnbackedPending(result)) {
    return {
      answer: "Не удалось сформировать карточку подтверждения. Повторите запрос, пожалуйста.",
      toolTrace: result.toolTrace,
      pendingActions: [],
    };
  }
  return result;
}

async function health() {
  if (!DEEPSEEK_API_KEY) return { ok: false, model: DEEPSEEK_MODEL, provider: "deepseek", aiOnline: false, error: "API-ключ DeepSeek не найден на сервере" };
  try {
    const response = await fetch(`${DEEPSEEK_BASE_URL}/models`, {
      headers: { Authorization: `Bearer ${DEEPSEEK_API_KEY}` },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return { ok: false, model: DEEPSEEK_MODEL, provider: "deepseek", aiOnline: false, error: `DeepSeek HTTP ${response.status}` };
    return { ok: true, model: DEEPSEEK_MODEL, provider: "deepseek", aiOnline: true };
  } catch (error) {
    return { ok: false, model: DEEPSEEK_MODEL, provider: "deepseek", aiOnline: false, error: error instanceof Error ? error.message : String(error) };
  }
}

app.get("/health", async () => health());

app.get("/metrics", async (_request, reply) => {
  reply.header("Content-Type", metricsRegister.contentType);
  return metricsRegister.metrics();
});

app.get("/api/exercises", async () => ({ exercises: EXERCISES }));

app.get("/api/workouts", async () => ({ workouts: await loadWorkouts() }));

app.get("/api/initial-state", async () =>
  InitialStateResponseSchema.parse({ workouts: seedWorkouts(), exercises: EXERCISES }),
);

const SIMPLE_BENCHMARK_MESSAGES = [
  "Сколько упражнений на спину?",
  "Найди упражнения на грудь без оборудования.",
  "Сколько упражнений для ног?",
  "Что входит в разминку перед силовой тренировкой?",
  "Перечисли упражнения на кор без оборудования.",
  "Сколько упражнений на плечи с гантелями?",
];

const COMPLEX_BENCHMARK_MESSAGES = [
  "Составь план тренировки на грудь из трёх упражнений с подходами и повторами и объясни, почему выбрал именно их.",
  "Сравни тренировки на спину и грудь и предложи, что добавить в план на неделю, объясни выбор.",
  "Составь последовательный план на неделю: силовые, кардио и растяжка, объясни распределение нагрузки.",
];

type BenchmarkTask = {
  message: string;
  sessionId: string;
  faultMode?: "error" | "timeout";
  bypassCache?: boolean;
  faultBudget?: boolean;
};

function benchmarkTaskFor(scenario: (typeof BENCHMARK_SCENARIOS)[number], index: number, runId: string): BenchmarkTask {
  const simple = SIMPLE_BENCHMARK_MESSAGES[index % SIMPLE_BENCHMARK_MESSAGES.length] ?? SIMPLE_BENCHMARK_MESSAGES[0] ?? "";
  const complex = COMPLEX_BENCHMARK_MESSAGES[index % COMPLEX_BENCHMARK_MESSAGES.length] ?? COMPLEX_BENCHMARK_MESSAGES[0] ?? "";
  const repeatedMessage = SIMPLE_BENCHMARK_MESSAGES[0] ?? "Сколько упражнений на спину?";
  if (scenario.mode === "repeated") {
    return { message: repeatedMessage, sessionId: `${runId}-repeat` };
  }
  if (scenario.mode === "simple") {
    return { message: `${simple} Вариант ${index + 1}.`, sessionId: `${runId}-simple-${index % 2}` };
  }
  if (scenario.mode === "complex") {
    return { message: `${complex} Вариант ${index + 1}.`, sessionId: `${runId}-complex-${index}` };
  }
  if (scenario.mode === "failure") {
    return {
      message: `${simple} Проверка отказа ${index + 1}.`,
      sessionId: `${runId}-failure-${index}`,
      faultMode: "error",
      bypassCache: true,
    };
  }
  if (scenario.mode === "rate_limit") {
    return { message: SIMPLE_BENCHMARK_MESSAGES[0] ?? "Сколько упражнений на спину?", sessionId: `${runId}-rate` };
  }
  if (scenario.mode === "budget") {
    return {
      message: `${simple} Проверка бюджета ${index + 1}.`,
      sessionId: `${runId}-budget-${index}`,
      faultBudget: true,
      bypassCache: true,
    };
  }
  if (index % 5 === 0) {
    return { message: `${complex} Смешанный запрос ${index + 1}.`, sessionId: `${runId}-mixed-c-${index}` };
  }
  if (index % 3 === 0) {
    return { message: repeatedMessage, sessionId: `${runId}-mixed-repeat` };
  }
  return { message: `${simple} Смешанный запрос ${index + 1}.`, sessionId: `${runId}-mixed-s-${index % 4}` };
}

async function runBenchmarkTask(
  task: BenchmarkTask,
  index: number,
  runId: string,
): Promise<BenchmarkRequestResult> {
  const startedAt = Date.now();
  try {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "x-benchmark-id": runId,
    };
    if (task.faultMode) headers["x-fault-model"] = task.faultMode;
    if (task.bypassCache) headers["x-bypass-cache"] = "1";
    if (task.faultBudget) headers["x-fault-budget"] = "1";
    const response = await fetch(`${BENCHMARK_BASE_URL}/api/agent/chat`, {
      method: "POST",
      headers,
      body: JSON.stringify({ message: task.message, sessionId: task.sessionId }),
      signal: AbortSignal.timeout(140_000),
    });
    const text = await response.text();
    let data: Record<string, unknown> = {};
    try {
      data = JSON.parse(text) as Record<string, unknown>;
    } catch {
      data = {};
    }
    const answerOrError =
      typeof data.answer === "string" ? data.answer : typeof data.error === "string" ? data.error : text.slice(0, 200);
    return {
      index,
      status: response.status,
      ok: response.ok,
      durationMs: Date.now() - startedAt,
      answerPreview: answerOrError.slice(0, 120),
      error: response.ok ? undefined : typeof data.error === "string" ? data.error : text.slice(0, 200),
    };
  } catch (error) {
    return {
      index,
      status: 0,
      ok: false,
      durationMs: Date.now() - startedAt,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

async function runBenchmarkPool(tasks: BenchmarkTask[], concurrency: number, runId: string): Promise<BenchmarkRequestResult[]> {
  const results = new Array<BenchmarkRequestResult>(tasks.length);
  let next = 0;
  async function worker(): Promise<void> {
    while (true) {
      const index = next;
      next += 1;
      if (index >= tasks.length) return;
      const task = tasks[index];
      if (!task) continue;
      results[index] = await runBenchmarkTask(task, index, runId);
    }
  }
  await Promise.all(Array.from({ length: Math.min(Math.max(1, concurrency), tasks.length) }, () => worker()));
  return results.filter((item): item is BenchmarkRequestResult => Boolean(item)).sort((a, b) => a.index - b.index);
}

function benchmarkPercentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return Math.round(sorted[index] ?? 0);
}

async function executeBenchmarkScenario(
  scenario: (typeof BENCHMARK_SCENARIOS)[number],
  requests: number,
  concurrency: number,
): Promise<BenchmarkRunRecord> {
  const runId = randomUUID();
  const tasks = Array.from({ length: requests }, (_, index) => benchmarkTaskFor(scenario, index, runId));
  const results = await runBenchmarkPool(tasks, concurrency, runId);
  const events = (await readTelemetryEvents(30)).filter((event) => event.benchmarkId === runId);
  const durations = results.map((result) => result.durationMs).sort((a, b) => a - b);
  const statusCounts: Record<string, number> = {};
  const routeCounts: Record<string, number> = {};
  const models = new Set<string>();
  let totalCostUsd = 0;
  let totalTokens = 0;
  let modelCalls = 0;
  let cacheHits = 0;
  for (const result of results) {
    const key = result.status === 0 ? "network_error" : String(result.status);
    statusCounts[key] = (statusCounts[key] ?? 0) + 1;
  }
  for (const event of events) {
    totalCostUsd += event.costUsd;
    totalTokens += event.totalTokens;
    modelCalls += event.modelCalls;
    if (event.cacheHit) cacheHits += 1;
    const route = event.route ?? "unknown";
    routeCounts[route] = (routeCounts[route] ?? 0) + 1;
    if (event.model) models.add(event.model);
  }
  const ok = results.filter((result) => result.ok).length;
  const errors = results.length - ok;
  const run: BenchmarkRunRecord = {
    id: runId,
    scenarioId: scenario.id,
    title: scenario.title,
    createdAt: new Date().toISOString(),
    params: { requests, concurrency },
    summary: {
      totalRequests: results.length,
      ok,
      errors,
      errorRate: results.length ? Math.round((errors / results.length) * 10_000) / 10_000 : 0,
      p50Ms: benchmarkPercentile(durations, 0.5),
      p95Ms: benchmarkPercentile(durations, 0.95),
      maxMs: durations.length ? Math.round(durations[durations.length - 1] ?? 0) : 0,
      totalCostUsd: Math.round(totalCostUsd * 1_000_000) / 1_000_000,
      totalTokens,
      modelCalls,
      cacheHits,
      routeCounts,
      statusCounts,
      models: [...models],
    },
    results,
  };
  await appendBenchmarkResult(run);
  return run;
}

const BenchmarkRunRequestSchema = z.object({
  scenarioId: z.string().min(1),
  requests: z.coerce.number().int().min(1).max(60).optional(),
  concurrency: z.coerce.number().int().min(1).max(10).optional(),
});

function benchmarkScenarioForClient(scenario: (typeof BENCHMARK_SCENARIOS)[number]) {
  if (scenario.mode !== "rate_limit" || USER_RATE_LIMIT_PER_MINUTE <= 0) return scenario;
  const requests = Math.max(scenario.defaultRequests, USER_RATE_LIMIT_PER_MINUTE + 5);
  return {
    ...scenario,
    defaultRequests: requests,
    description: `${scenario.description} Текущий лимит: ${USER_RATE_LIMIT_PER_MINUTE}/мин; сценарий отправит ${requests} запросов.`,
  };
}

app.get("/api/benchmarks/scenarios", async () => ({ scenarios: BENCHMARK_SCENARIOS.map(benchmarkScenarioForClient) }));

app.get("/api/benchmarks/results", async () => ({ runs: await loadBenchmarkResults() }));

app.get("/api/benchmarks/baseline", async () => ({ baseline: await loadDay33Baseline() }));

type BaselineSummaryView = {
  totalRequests?: number;
  ok?: number;
  errors?: number;
  errorRate?: number;
  p50Ms?: number;
  p95Ms?: number;
  maxMs?: number;
  totalCostUsd?: number;
  totalTokens?: number;
  modelCalls?: number;
  cacheHits?: number;
  models?: string[];
  statusCounts?: Record<string, number>;
  routeCounts?: Record<string, number>;
};

type BaselineDocument = {
  source?: string;
  createdAt?: string;
  runs?: Array<{ scenarioId: string; title?: string; summary?: BaselineSummaryView }>;
};

app.get("/api/benchmarks/report", async () => {
  const roundUsd = (value: number) => Math.round(value * 1_000_000) / 1_000_000;
  const runs = await loadBenchmarkResults();
  const latestByScenario = new Map<string, BenchmarkRunRecord>();
  for (const run of runs) {
    if (!latestByScenario.has(run.scenarioId)) latestByScenario.set(run.scenarioId, run);
  }
  const baselineDoc = (await loadDay33Baseline()) as BaselineDocument | null;
  const baselineByScenario = new Map<string, { title?: string; summary?: BaselineSummaryView }>();
  for (const baselineRun of baselineDoc?.runs ?? []) {
    baselineByScenario.set(baselineRun.scenarioId, { title: baselineRun.title, summary: baselineRun.summary });
  }

  const rows = BENCHMARK_SCENARIOS.map((scenario) => {
    const latest = latestByScenario.get(scenario.id) ?? null;
    const base = baselineByScenario.get(scenario.id) ?? null;
    const latestCost = latest?.summary.totalCostUsd;
    const baseCost = base?.summary?.totalCostUsd;
    let costDeltaPct: number | null = null;
    if (typeof latestCost === "number" && typeof baseCost === "number") {
      if (baseCost > 0) costDeltaPct = Math.round(((latestCost - baseCost) / baseCost) * 1_000) / 10;
      else if (latestCost === 0) costDeltaPct = 0;
    }
    return {
      scenarioId: scenario.id,
      title: scenario.title,
      description: scenario.description,
      latest: latest
        ? {
            id: latest.id,
            createdAt: latest.createdAt,
            params: latest.params,
            summary: latest.summary,
          }
        : null,
      baseline: base
        ? {
            title: base.title ?? scenario.title,
            summary: base.summary ?? {},
          }
        : null,
      costDeltaPct,
    };
  });

  let requests = 0;
  let ok = 0;
  let errors = 0;
  let totalCostUsd = 0;
  let totalTokens = 0;
  let modelCalls = 0;
  let cacheHits = 0;
  let baselineCostUsd = 0;
  let comparableD34CostUsd = 0;
  let baselineComparableScenarios = 0;
  let rateLimitRejected = 0;
  for (const row of rows) {
    const summary = row.latest?.summary;
    if (!summary) continue;
    requests += summary.totalRequests;
    ok += summary.ok;
    errors += summary.errors;
    totalCostUsd += summary.totalCostUsd;
    totalTokens += summary.totalTokens;
    modelCalls += summary.modelCalls;
    cacheHits += summary.cacheHits;
    rateLimitRejected += summary.routeCounts?.rate_limit ?? 0;
    const baselineCost = row.baseline?.summary?.totalCostUsd;
    if (typeof baselineCost === "number") {
      baselineCostUsd += baselineCost;
      comparableD34CostUsd += summary.totalCostUsd;
      baselineComparableScenarios += 1;
    }
  }

  return {
    generatedAt: new Date().toISOString(),
    baselineSource: baselineDoc?.source ?? null,
    limits: {
      perMinute: USER_RATE_LIMIT_PER_MINUTE,
      perDay: USER_RATE_LIMIT_PER_DAY,
    },
    rows,
    totals: {
      requests,
      ok,
      errors,
      errorRate: requests ? Math.round((errors / requests) * 10_000) / 10_000 : 0,
      totalCostUsd: roundUsd(totalCostUsd),
      totalTokens,
      modelCalls,
      cacheHits,
      baselineCostUsd: roundUsd(baselineCostUsd),
      comparableD34CostUsd: roundUsd(comparableD34CostUsd),
      baselineSavingsPct:
        baselineCostUsd > 0
          ? Math.round(((baselineCostUsd - comparableD34CostUsd) / baselineCostUsd) * 1_000) / 10
          : null,
      baselineComparableScenarios,
      rateLimitPassed: Math.max(0, requests - rateLimitRejected),
      rateLimitRejected,
    },
  };
});

app.post("/api/benchmarks/run", async (request, reply) => {
  const parsed = BenchmarkRunRequestSchema.safeParse(request.body);
  if (!parsed.success) return reply.status(400).send({ error: "Некорректные параметры сценария замера" });
  const scenario = BENCHMARK_SCENARIOS.find((item) => item.id === parsed.data.scenarioId);
  if (!scenario) return reply.status(404).send({ error: "Сценарий замера не найден" });
  const defaultRequests =
    scenario.mode === "rate_limit" && USER_RATE_LIMIT_PER_MINUTE > 0
      ? Math.max(scenario.defaultRequests, USER_RATE_LIMIT_PER_MINUTE + 5)
      : scenario.defaultRequests;
  const requests = parsed.data.requests ?? defaultRequests;
  const concurrency = parsed.data.concurrency ?? scenario.defaultConcurrency;
  resetCircuitBreakers("bench");
  const run = await executeBenchmarkScenario(scenario, requests, concurrency);
  return { run };
});

app.delete("/api/benchmarks/results", async () => {
  await clearBenchmarkResults();
  return { ok: true, cleared: "benchmark_results" };
});

app.post("/api/admin/clear", async () => {
  responseCache.clear();
  pendingStore.clear();
  recentRequestKeys.clear();
  rateWindows.clear();
  resetCircuitBreakers();
  await saveWorkouts(seedWorkouts());
  await resetConversations();
  await clearBenchmarkResults();
  let observerCleared = false;
  try {
    const response = await fetch(`${OBSERVER_INTERNAL_URL}/admin/clear`, {
      method: "POST",
      signal: AbortSignal.timeout(3000),
    });
    observerCleared = response.ok;
  } catch {
    observerCleared = false;
  }
  return {
    ok: true,
    cleared: {
      workoutsResetToPreset: 2,
      conversations: true,
      pendingActions: true,
      responseCache: true,
      benchmarkResults: true,
      rateLimitWindows: true,
      observerConversations: observerCleared,
    },
    kept: { telemetry: true, indexes: true, monitoring: true, budget: true },
  };
});

app.delete("/api/workouts/:id", async (request, reply) => {
  const parsed = z.object({ id: z.string().min(1) }).safeParse(request.params);
  if (!parsed.success) return reply.status(400).send({ error: "Некорректный id тренировки" });
  const workouts = await loadWorkouts();
  const index = workouts.findIndex((item) => item.id === parsed.data.id);
  if (index === -1) return reply.status(404).send({ error: "Тренировка не найдена" });
  const [deleted] = workouts.splice(index, 1);
  if (!deleted) return reply.status(404).send({ error: "Тренировка не найдена" });
  await saveWorkouts(workouts);
  responseCache.clear();
  return DeleteWorkoutResponseSchema.parse({ ok: true, deletedId: deleted.id });
});

function headerString(value: unknown): string | undefined {
  if (Array.isArray(value)) return typeof value[0] === "string" ? value[0] : undefined;
  return typeof value === "string" ? value : undefined;
}

function friendlyModelError(error: unknown): string {
  const type = classifyAiError(error);
  if (type === "timeout") return "Модель не ответила вовремя. Попробуйте повторить запрос.";
  if (type === "rate_limit") return "Модель временно перегружена. Попробуйте через несколько секунд.";
  if (type === "config_error") return "AI-сервис не настроен: проверьте API-ключ.";
  if (type === "daily_budget_exceeded") {
    return "Дневной бюджет сервиса исчерпан. Кэшированные запросы продолжают работать; попробуйте завтра.";
  }
  if (type === "queue_full" || type === "queue_timeout") {
    return "Сервис перегружен. Попробуйте через несколько секунд.";
  }
  return "AI-сервис временно недоступен. Попробуйте через минуту.";
}

app.post("/api/agent/chat", async (request, reply) => {
  const parsed = AgentRequestSchema.safeParse(request.body);
  if (!parsed.success) return reply.status(400).send({ error: "Нужно непустое сообщение" });
  const sessionId = parsed.data.sessionId?.trim() || `ip:${request.ip}`;
  const benchmarkId = headerString(request.headers["x-benchmark-id"]);
  const faultMode = normalizeFaultMode(headerString(request.headers["x-fault-model"]));
  const bypassCache = headerString(request.headers["x-bypass-cache"]) === "1";
  const faultBudget = ALLOW_FAULT_INJECTION && headerString(request.headers["x-fault-budget"]) === "1";
  const repeated = isRepeatedRequest(`chat:${sessionId}:${requestHash(parsed.data.message.trim().toLowerCase())}`);
  if (repeated) agentRepeatedRequestsTotal.inc({ type: "chat" });
  const telemetry = createTelemetryState(
    String(request.id),
    "chat",
    DEEPSEEK_MODEL_COMPLEX,
    repeated,
    parsed.data.message.slice(0, 160),
  );
  telemetry.benchmarkId = benchmarkId;

  const rate = checkUserRateLimit(sessionId);
  if (!rate.allowed) {
    userRateLimitRejectionsTotal.inc();
    telemetry.route = "rate_limit";
    telemetry.errorType = "rate_limited";
    await finishAgentTelemetry(telemetry, 429);
    reply.header("Retry-After", String(rate.retryAfterSeconds));
    return reply.status(429).send({
      error: `Лимит запросов исчерпан. Повторите через ${rate.retryAfterSeconds} сек.`,
      code: "RATE_LIMITED",
      retryAfterSeconds: rate.retryAfterSeconds,
    });
  }

  const routeInfo = classifyRequest(parsed.data.message, Boolean(findPendingForSession(sessionId)));
  telemetry.model = routeInfo.model;
  telemetry.route = routeInfo.route;
  const cacheKey = routeInfo.cacheable && !bypassCache ? cacheKeyFor(routeInfo, parsed.data.message) : null;

  if (cacheKey) {
    const cached = getCachedResponse(cacheKey);
    if (cached !== null) {
      cacheRequestsTotal.inc({ result: "hit" });
      telemetry.route = "cache";
      telemetry.cacheHit = true;
      await appendConversationMessages(sessionId, [
        { role: "user", content: parsed.data.message },
        { role: "assistant", content: cached },
      ]);
      await finishAgentTelemetry(telemetry, 200);
      reply.header("x-route", "cache");
      return {
        answer: cached,
        toolTrace: [{ name: "cache", args: { key: cacheKey }, ok: true, summary: "ответ из кэша" }],
        pendingActions: [],
      };
    }
    cacheRequestsTotal.inc({ result: "miss" });
  }

  const budget = faultBudget
    ? { ok: false, reservationUsd: 0, spentUsd: DAILY_BUDGET_USD, limitUsd: DAILY_BUDGET_USD, remainingUsd: 0 }
    : tryReserveBudget();
  if (!budget.ok) {
    dailyBudgetRejectionsTotal.inc();
    telemetry.route = "budget_rejected";
    telemetry.errorType = "daily_budget_exceeded";
    await finishAgentTelemetry(telemetry, 429);
    const retryAfterSeconds = secondsUntilUtcMidnight();
    reply.header("Retry-After", String(Math.min(retryAfterSeconds, 3600)));
    return reply.status(429).send({
      error: `Дневной бюджет сервиса исчерпан ($${budget.spentUsd.toFixed(4)} из $${budget.limitUsd.toFixed(2)}). Кэшированные запросы продолжают работать; попробуйте завтра.`,
      code: "DAILY_BUDGET_EXCEEDED",
      retryAfterSeconds,
    });
  }
  const reservationUsd = budget.reservationUsd;
  let slot: QueueSlot | null = null;

  try {
    try {
      const queue = benchmarkId ? benchmarkLlmQueue : userLlmQueue;
      slot = await queue.acquire();
    } catch (error) {
      const code = (error as { code?: string }).code ?? "QUEUE_FULL";
      const queueErrorType = code === "QUEUE_TIMEOUT" ? "queue_timeout" : "queue_full";
      telemetry.route = "queue_rejected";
      telemetry.errorType = queueErrorType;
      await finishAgentTelemetry(telemetry, 503);
      return reply.status(503).send({
        error: friendlyModelError(Object.assign(error as Error, { errorType: queueErrorType })),
        code,
        retryAfterSeconds: 5,
      });
    }

    const rag = knowledgeSearch(parsed.data.message, routeInfo.route === "simple" ? 1 : 2)
      .map((item) => `[${item.source}] ${item.title}: ${item.text}`)
      .join("\n");
    const conversation = await getConversationContext(sessionId);
    const includeHistory = routeInfo.route === "complex" || !routeInfo.cacheable;
    const historyMessages = includeHistory ? conversation.messages : [];
    const summary = includeHistory ? conversation.summary : "";
    const messages: ChatMessage[] = [
      {
        role: "system",
        content:
          routeInfo.route === "simple" && routeInfo.cacheable
            ? simpleSystemPrompt(rag)
            : systemPrompt(rag, summary),
      },
      ...historyMessages.map((message) => ({ role: message.role, content: message.content })),
      { role: "user", content: parsed.data.message },
    ];
    const result = await runChatAgent(messages, telemetry, sessionId, routeInfo.model, faultMode);
    if (cacheKey && result.pendingActions.length === 0) setCachedResponse(cacheKey, result.answer);
    const historyAnswer = result.pendingActions.length
      ? `Ожидает подтверждения пользователя (действие НЕ выполнено): ${result.answer}`
      : result.answer;
    await appendConversationMessages(sessionId, [
      { role: "user", content: parsed.data.message },
      { role: "assistant", content: historyAnswer },
    ]);
    await maybeSummarizeConversation(sessionId, telemetry);
    await finishAgentTelemetry(telemetry, 200);
    reply.header("x-route", routeInfo.route);
    return result;
  } catch (error) {
    telemetry.errorType = classifyAiError(error);
    await finishAgentTelemetry(telemetry, 503);
    return reply.status(503).send({
      error: friendlyModelError(error),
      code: telemetry.errorType === "timeout" ? "MODEL_TIMEOUT" : "MODEL_UNAVAILABLE",
      retryAfterSeconds: 5,
    });
  } finally {
    if (slot) slot.release();
    settleBudget(reservationUsd, telemetry.costUsd);
  }
});

app.post("/api/agent/confirm", async (request, reply) => {
  const parsed = ConfirmRequestSchema.safeParse(request.body);
  if (!parsed.success) return reply.status(400).send({ error: "Некорректное подтверждение" });
  const repeated = isRepeatedRequest(`confirm:${parsed.data.actionId}`);
  if (repeated) agentRepeatedRequestsTotal.inc({ type: "confirm" });
  const telemetry = createTelemetryState(String(request.id), "confirm", DEEPSEEK_MODEL_COMPLEX, repeated);
  telemetry.route = "confirm";
  const record = pendingStore.get(parsed.data.actionId);
  if (!record) {
    telemetry.errorType = "action_not_found";
    await finishAgentTelemetry(telemetry, 404);
    return reply.status(404).send({ error: "Действие не найдено или уже истекло" });
  }
  telemetry.model = record.model ?? DEEPSEEK_MODEL_COMPLEX;
  pendingStore.delete(parsed.data.actionId);
  if (!parsed.data.approve) {
    if (record.sessionId) {
      await appendConversationMessages(record.sessionId, [{ role: "assistant", content: "Действие отменено." }]);
      await maybeSummarizeConversation(record.sessionId, telemetry);
    }
    await finishAgentTelemetry(telemetry, 200);
    return ConfirmResponseSchema.parse({ ok: true, answer: "Действие отменено.", toolTrace: [], pendingActions: [] });
  }

  const result = await applyPending(record.action);
  if (result.ok) responseCache.clear();
  if (!result.ok) telemetry.errorType = "action_failed";
  const trace: ToolTrace[] = [
    {
      name: record.action.tool,
      args: record.action.args,
      ok: result.ok,
      summary: result.ok ? "выполнено после подтверждения" : result.error ?? "ошибка",
    },
  ];
  const messages: ChatMessage[] = [
    ...record.messages,
    { role: "tool", tool_call_id: record.toolCallId, content: JSON.stringify(result) },
    {
      role: "system",
      content:
        "Пользователь подтвердил действие. Изменение уже выполнено backend. Не повторяй уже выполненное действие и не проси подтвердить его ещё раз. Если в исходном запросе пользователя остались другие шаги (например, найти упражнения и добавить их в тренировку), продолжи выполнение через инструменты; для новых изменений backend создаст отдельное подтверждение.",
    },
  ];

  let reservationUsd = 0;
  let slot: QueueSlot | null = null;
  try {
    const budget = tryReserveBudget();
    if (!budget.ok) {
      dailyBudgetRejectionsTotal.inc();
      throw Object.assign(new Error("Дневной бюджет сервиса исчерпан"), { errorType: "daily_budget_exceeded" });
    }
    reservationUsd = budget.reservationUsd;
    slot = await userLlmQueue.acquire();
    const final = await runAgent(messages, trace, true, telemetry, record.sessionId, telemetry.model);
    if (record.sessionId) {
      const historyAnswer = final.pendingActions.length
        ? `Ожидает подтверждения пользователя (действие НЕ выполнено): ${final.answer}`
        : final.answer;
      await appendConversationMessages(record.sessionId, [{ role: "assistant", content: historyAnswer }]);
      await maybeSummarizeConversation(record.sessionId, telemetry);
    }
    await finishAgentTelemetry(telemetry, 200);
    return ConfirmResponseSchema.parse({
      ok: result.ok,
      answer: final.answer,
      toolTrace: final.toolTrace,
      pendingActions: final.pendingActions,
    });
  } catch (error) {
    request.log.warn({ err: error, actionId: parsed.data.actionId }, "AI confirmation follow-up failed");
    const errorCode = (error as { code?: string }).code;
    const fallbackKind =
      classifyAiError(error) === "daily_budget_exceeded"
        ? "budget_fallback"
        : errorCode === "QUEUE_FULL" || errorCode === "QUEUE_TIMEOUT"
          ? "queue_fallback"
          : "model_fallback";
    fallbackResponsesTotal.inc({ kind: fallbackKind });
    telemetry.errorType = result.ok ? fallbackKind : (result.error ?? "action_failed");
    const fallbackAnswer = confirmationFallback(result);
    if (record.sessionId) {
      await appendConversationMessages(record.sessionId, [{ role: "assistant", content: fallbackAnswer }]);
    }
    await finishAgentTelemetry(telemetry, 200);
    return ConfirmResponseSchema.parse({
      ok: result.ok,
      answer: fallbackAnswer,
      toolTrace: trace,
      pendingActions: [],
    });
  } finally {
    if (slot) slot.release();
    if (reservationUsd > 0) settleBudget(reservationUsd, telemetry.costUsd);
  }
});

app.setErrorHandler((error, _request, reply) => {
  _request.log.error(error);
  const status = typeof (error as { statusCode?: unknown }).statusCode === "number" ? (error as { statusCode: number }).statusCode : 500;
  reply.status(status).send({ error: error instanceof Error ? error.message : "Внутренняя ошибка" });
});

await loadBudgetState();
await app.listen({ host: "0.0.0.0", port: PORT });



