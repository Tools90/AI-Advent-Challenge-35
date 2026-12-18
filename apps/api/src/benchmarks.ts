import { promises as fs } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type BenchmarkMode = "repeated" | "simple" | "complex" | "mixed" | "failure" | "rate_limit" | "budget";

export type BenchmarkScenario = {
  id: string;
  title: string;
  description: string;
  defaultRequests: number;
  defaultConcurrency: number;
  mode: BenchmarkMode;
};

export type BenchmarkRequestResult = {
  index: number;
  status: number;
  ok: boolean;
  durationMs: number;
  answerPreview?: string;
  error?: string;
};

export type BenchmarkSummary = {
  totalRequests: number;
  ok: number;
  errors: number;
  errorRate: number;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
  totalCostUsd: number;
  totalTokens: number;
  modelCalls: number;
  cacheHits: number;
  routeCounts: Record<string, number>;
  statusCounts: Record<string, number>;
  models: string[];
};

export type BenchmarkRunRecord = {
  id: string;
  scenarioId: string;
  title: string;
  createdAt: string;
  params: { requests: number; concurrency: number };
  summary: BenchmarkSummary;
  results: BenchmarkRequestResult[];
};

const moduleDir = dirname(fileURLToPath(import.meta.url));
const dataDir = process.env.DATA_FILE ? dirname(resolve(process.env.DATA_FILE)) : resolve(moduleDir, "../data");

export const BENCHMARK_RESULTS_FILE = process.env.BENCHMARK_RESULTS_FILE ?? resolve(dataDir, "benchmarks.json");
export const DAY33_BASELINE_FILE = process.env.DAY33_BASELINE_FILE ?? resolve(moduleDir, "day33-baseline.json");

export const BENCHMARK_SCENARIOS: BenchmarkScenario[] = [
  {
    id: "repeated-simple",
    title: "Повторяющиеся простые запросы",
    description: "Один и тот же простой вопрос несколько раз: проверка кэша, flash-маршрута и нулевой стоимости повторов.",
    defaultRequests: 10,
    defaultConcurrency: 1,
    mode: "repeated",
  },
  {
    id: "simple-cheap",
    title: "Простые сценарии на flash",
    description: "Короткие вопросы по каталогу и методичке: должны уходить на дешёвую модель deepseek-flash.",
    defaultRequests: 10,
    defaultConcurrency: 2,
    mode: "simple",
  },
  {
    id: "complex-premium",
    title: "Сложные сценарии на pro",
    description: "Составление плана и объяснение выбора: уходит на основную модель deepseek-v4-pro.",
    defaultRequests: 5,
    defaultConcurrency: 2,
    mode: "complex",
  },
  {
    id: "mixed-load",
    title: "Смешанная параллельная нагрузка",
    description: "Простые, повторяющиеся и сложные запросы одновременно: очередь, задержки и стоимость.",
    defaultRequests: 18,
    defaultConcurrency: 3,
    mode: "mixed",
  },
  {
    id: "model-failure",
    title: "Модель недоступна",
    description: "Запросы с имитацией ошибки модели: проверка ретраев, circuit breaker и понятного ответа вместо пустоты.",
    defaultRequests: 6,
    defaultConcurrency: 3,
    mode: "failure",
  },
  {
    id: "rate-limit",
    title: "Лимит запросов пользователя",
    description: "Серия запросов от одного пользователя: после лимита должны прийти понятные 429 с Retry-After.",
    defaultRequests: 35,
    defaultConcurrency: 2,
    mode: "rate_limit",
  },
  {
    id: "budget-guard",
    title: "Дневной бюджет сервиса",
    description: "Имитация исчерпанного дневного бюджета: LLM-запросы получают понятный 429 DAILY_BUDGET_EXCEEDED без падения сервиса.",
    defaultRequests: 3,
    defaultConcurrency: 1,
    mode: "budget",
  },
];

export async function loadBenchmarkResults(): Promise<BenchmarkRunRecord[]> {
  try {
    const parsed = JSON.parse(await fs.readFile(BENCHMARK_RESULTS_FILE, "utf8")) as { runs?: BenchmarkRunRecord[] };
    return Array.isArray(parsed.runs) ? parsed.runs : [];
  } catch {
    return [];
  }
}

export async function appendBenchmarkResult(run: BenchmarkRunRecord): Promise<void> {
  const runs = await loadBenchmarkResults();
  runs.unshift(run);
  await fs.mkdir(dirname(BENCHMARK_RESULTS_FILE), { recursive: true });
  const tmp = `${BENCHMARK_RESULTS_FILE}.tmp`;
  await fs.writeFile(tmp, JSON.stringify({ runs: runs.slice(0, 30) }, null, 2), "utf8");
  await fs.rename(tmp, BENCHMARK_RESULTS_FILE);
}

export async function clearBenchmarkResults(): Promise<void> {
  await fs.mkdir(dirname(BENCHMARK_RESULTS_FILE), { recursive: true });
  const tmp = `${BENCHMARK_RESULTS_FILE}.tmp`;
  await fs.writeFile(tmp, JSON.stringify({ runs: [] }, null, 2), "utf8");
  await fs.rename(tmp, BENCHMARK_RESULTS_FILE);
}

export async function loadDay33Baseline(): Promise<unknown | null> {
  try {
    const raw = await fs.readFile(DAY33_BASELINE_FILE, "utf8");
    return JSON.parse(raw.replace(/^\uFEFF/, "")) as unknown;
  } catch {
    return null;
  }
}
