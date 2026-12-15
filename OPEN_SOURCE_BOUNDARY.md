# Open-source boundary

## Included

- React web application and user-facing optimization job UI.
- Node.js API, authentication, profiles, workspaces, and administration.
- PostgreSQL job admission, idempotency, leases, retries, cancellation, dead
  letters, queue maintenance, and entitlement settlement.
- Process-local job signals, runner, worker process lifecycle, worker-thread
  messaging, combined hooks, and health-state primitives.
- OptimizerPort v1, payload validation, and exhaustive job dispatch.
- Schedule and scenario-comparison public request/result types.
- Sanitized, frozen site-comparison results and selected schedule evidence under
  `public/benchmarks/`; publication fields and validation are described in
  [the site benchmark guide](docs/site-benchmark.md).

## Not included

- Production OptimizerPort composition roots.
- Candidate generation and pruning.
- Optimization rules and dynamic rule execution.
- Assignment solvers and search strategies.
- Economic objective implementation.
- Scenario-comparison calculation services.
- Private result formatting, optimizer benchmarks, fixtures, and diagnostics.

## Server imports

Keep shared API contracts in `src/lib` or `shared`. Server modules must not
import page or component types. The architecture check also follows runtime
imports through shared code and workers. Import the specific locale module
needed by a server path instead of either application-wide copy index.

## Runtime behavior

The API authenticates requests, validates and queues jobs, and handles queries
and cancellation. PostgreSQL stores jobs for the external worker. In an
API-only deployment, jobs stay queued until a compatible worker is available;
the API does not generate substitute results. A private combined build can
register the real `OptimizerPort` on the service host and process jobs with one
local thread while the optional Aliyun ECS worker is stopped.

The executor returns a calculation result. The public worker validates it and
commits history, saved-plan usage, reserved items and billing under the current
attempt's lock. Completion preserves later workspace edits, including cleared
fields. The durable completion event drives usage, onboarding and behavior
records after success. Comparison usage and terminal execution failures also
use durable events. An attempt that will retry must leave the usage key free
for the final outcome. Consumers must tolerate replay of the same job ID.

The public worker runtime requires an explicitly registered OptimizerPort v1
before it can become ready or claim work. Missing or incompatible ports fail
fast during worker initialization.
