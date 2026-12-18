import { collectDefaultMetrics, Counter, Gauge, Histogram, register } from "prom-client";

collectDefaultMetrics({ register, prefix: "ai_trainer_" });

export const httpRequestsTotal = new Counter({
  name: "http_requests_total",
  help: "Total HTTP requests handled by the AI Trainer API",
  labelNames: ["method", "route", "status"],
  registers: [register],
});

export const httpRequestDurationSeconds = new Histogram({
  name: "http_request_duration_seconds",
  help: "HTTP request duration in seconds",
  labelNames: ["method", "route"],
  buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 30, 60, 120],
  registers: [register],
});

export const llmRequestsTotal = new Counter({
  name: "llm_requests_total",
  help: "Total LLM API calls",
  labelNames: ["model", "provider", "status"],
  registers: [register],
});

export const llmRequestDurationSeconds = new Histogram({
  name: "llm_request_duration_seconds",
  help: "LLM API call duration in seconds",
  labelNames: ["model", "provider"],
  buckets: [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 30, 60, 120],
  registers: [register],
});

export const llmTokensTotal = new Counter({
  name: "llm_tokens_total",
  help: "Total LLM tokens by type",
  labelNames: ["model", "type"],
  registers: [register],
});

export const llmCostUsdTotal = new Counter({
  name: "llm_cost_usd_total",
  help: "Estimated LLM cost in USD",
  labelNames: ["model"],
  registers: [register],
});

export const llmErrorsTotal = new Counter({
  name: "llm_errors_total",
  help: "Total LLM errors by type",
  labelNames: ["type"],
  registers: [register],
});

export const agentRequestsTotal = new Counter({
  name: "agent_requests_total",
  help: "Total agent requests by endpoint and status",
  labelNames: ["endpoint", "status"],
  registers: [register],
});

export const agentRequestDurationSeconds = new Histogram({
  name: "agent_request_duration_seconds",
  help: "Top-level agent request duration in seconds",
  labelNames: ["endpoint"],
  buckets: [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 30, 60, 120],
  registers: [register],
});

export const agentToolCallsTotal = new Counter({
  name: "agent_tool_calls_total",
  help: "Total agent tool calls by tool and outcome",
  labelNames: ["tool", "outcome"],
  registers: [register],
});

export const agentModelCallsTotal = new Counter({
  name: "agent_model_calls_total",
  help: "Total model calls made inside agent requests",
  labelNames: ["endpoint"],
  registers: [register],
});

export const agentRepeatedRequestsTotal = new Counter({
  name: "agent_repeated_requests_total",
  help: "Total repeated agent requests by type",
  labelNames: ["type"],
  registers: [register],
});

export const cacheRequestsTotal = new Counter({
  name: "cache_requests_total",
  help: "Response cache lookups by result",
  labelNames: ["result"],
  registers: [register],
});

export const routeRequestsTotal = new Counter({
  name: "route_requests_total",
  help: "Agent requests by routing tier",
  labelNames: ["route"],
  registers: [register],
});

export const llmRetriesTotal = new Counter({
  name: "llm_retries_total",
  help: "LLM retries by reason",
  labelNames: ["reason"],
  registers: [register],
});

export const llmTimeoutsTotal = new Counter({
  name: "llm_timeouts_total",
  help: "LLM timeout failures",
  registers: [register],
});

export const userRateLimitRejectionsTotal = new Counter({
  name: "user_rate_limit_rejections_total",
  help: "Requests rejected by per-user rate limit",
  registers: [register],
});

export const dailyBudgetRejectionsTotal = new Counter({
  name: "daily_budget_rejections_total",
  help: "LLM requests rejected by daily service budget",
  registers: [register],
});

export const dailyBudgetSpentUsd = new Gauge({
  name: "daily_budget_spent_usd",
  help: "Estimated service spend for the current budget day",
  registers: [register],
});

export const dailyBudgetLimitUsd = new Gauge({
  name: "daily_budget_limit_usd",
  help: "Configured daily service budget in USD",
  registers: [register],
});

export const queueDepth = new Gauge({
  name: "queue_depth",
  help: "Number of requests waiting for an LLM slot",
  registers: [register],
});

export const queueWaitSeconds = new Histogram({
  name: "queue_wait_seconds",
  help: "Time spent waiting for an LLM slot",
  buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 20, 30],
  registers: [register],
});

export const queueRejectionsTotal = new Counter({
  name: "queue_rejections_total",
  help: "Queue rejections by reason",
  labelNames: ["reason"],
  registers: [register],
});

export const circuitBreakerState = new Gauge({
  name: "circuit_breaker_state",
  help: "Circuit breaker state by model and traffic scope (1 = open, 0 = closed)",
  labelNames: ["model", "scope"],
  registers: [register],
});

export const fallbackResponsesTotal = new Counter({
  name: "fallback_responses_total",
  help: "Fallback responses by kind",
  labelNames: ["kind"],
  registers: [register],
});

export { register as metricsRegister };
