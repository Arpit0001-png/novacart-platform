# Architecture & Engineering Reference (`MCA-FSD-APP-001`)

## 1. System Topology
```mermaid
flowchart LR
  User["Browser / Client"] --> LB["Nginx Layer-7 LB (least_conn, gzip, rate-limit)"]
  LB --> API["Node.js 24 App Pods (Stateless, HPA 3..12)"]
  API --> Cache["In-Process Bounded LRU Cache (TTL + Prefix Invalidation)"]
  API --> DB["SQLite WAL / Managed PostgreSQL (Indexed Primary + Read Replicas)"]
  API --> CB["Circuit Breaker (Payment Gateway Isolation)"]
  API --> Prom["Prometheus (/metrics) & Structured JSON Logs"]
  Prom --> Alert["Alertmanager (p95 > 150ms, 5xx > 1%, DB p95 > 25ms)"]
```

## 2. SLO & Alerting Matrix
| Metric | Baseline Risk | Target SLO | Measurement Window | Alert Rule |
|---|---|---|---|---|
| Availability | Unhandled faults during peaks | >= 99.9% | Rolling 5m / 30d | `HighErrorRate5xx` |
| API p95 Latency | Full-table scans & N+1 queries | <= 150 ms | Sliding 2,000 reqs | `HighP95Latency` |
| Server Error Rate (5xx) | Cascading upstream timeouts | <= 1.0% | Rolling 5m | `HighErrorRate5xx` |
| DB Query p95 | Unindexed lookups | <= 25 ms | Sliding 2,000 reqs | `DatabaseLatencyDegraded` |

## 3. Verified Benchmark Summary (`scripts/benchmark.js`)
Measured locally on Node v24.19.0 (`benchmarks/latest-report.json`):
- **Baseline (240 reqs @ 20 concurrency, uncached, uncompressed):** `2,427.2 RPS`, `18.21 ms` p95 latency, `1,976 B` avg payload, `0%` cache hit.
- **Optimized (240 reqs @ 20 concurrency, indexed + LRU + gzip):** `3,017.3 RPS` (**+24.3%**), `8.27 ms` p95 latency (**-54.6%**), `876 B` avg payload (**-55.7%** bandwidth), `98.3%` cache hit, `0%` errors.
- **2x Traffic Spike (480 reqs @ 40 concurrency, Optimized):** `4,104.8 RPS`, `12.46 ms` p95 latency, `100%` cache hit, `0%` errors.
