# MoSCoW prioritization of architecture improvements

This is a **value-first** product-priority view of all 64 items in the canonical [improvement tracker](IMPROVEMENT_TRACKER.md), not a second backlog. It reflects the [PRD](PRD.md): a single-restaurant dissertation prototype focused on helping managers prepare services, reuse reports, and judge whether forecasts are accurate. Last reviewed: 2026-11-09.

**Must** = direct, high-value product outcomes or the minimum safeguards and tests required to deliver them safely. **Should** = meaningful usability, scalability, or operational benefit that can follow the next product increment. **Could** = lower-evidence optimization or structural work. **Won't for now** = explicitly deferred or outside current single-restaurant scope; reconsider if the user or product direction changes.

Priority is independent of delivery state. A Must can already be **Done**, and a Could can be **Open**. The [tracker](IMPROVEMENT_TRACKER.md) alone records authoritative work state and evidence; the [Trello board](../agents/TRELLO_BOARD_WORKFLOW.md) mirrors it. Original numbers remain stable identifiers, but this ranking is an explicit user-directed departure from numeric implementation order. These priorities are provisional because there are no measured traffic, error-budget, or delivery-deadline constraints yet.

## PM priority override — 19 November 2026

**Chatbot completion takes precedence over all other project work.** Execute **#65 authentication → #66 live AI verification → #67 release acceptance/closure**, under #54 and #55, before resuming the earlier sequence below. These three new Must work packages bring the tracker to 67 items; the earlier counts and ranking below are historical context. Necessary chatbot security and release checks remain part of the priority work. Other tasks retain their actual statuses. #52 remains a separate off-by-default pilot after core chatbot completion. The PM resumed configuration verification on 20 November: #65 fresh-preview inference passed. #66 independent verification and #67 accepted final production release also passed; parents #54/#55 are Done. Future chatbot changes retain safety/release gates. This does not authorize repeated unchanged-configuration retries. See [the ordered plan](../chatbot/CHATBOT_BLOCKER_RESOLUTION.md).

## Earlier value-first sequence (superseded by the priority override)

**Workflow research follow-up, 19 November:** #68 adds the token/process efficiency proposal (Should), bringing the tracker to 68 items. Its implementation follows chatbot #65–67; tool research alone does not change delivery rules. See the [architecture plan (archived plan)](../../archived-docs/agents/TOKEN_EFFICIENCY_WORKFLOW_PLAN.md); #68 now follows [token usage optimisation actions](../agents/TOKEN_USAGE_OPTIMISATION_ACTIONS.md).

1. **Make training and demand writes safe, then prove forecast usefulness:** #17's mutating web retraining route is removed in the forecast-serving update but a durable job is still absent; resolve #62's demand-write permission gap. #20 is Done, while #21 still needs genuine completed-service actuals. Use real outcomes for #61's baseline-versus-model benchmark before changing algorithms or making performance claims from demo data.
2. **Close release verification on the redesigned manager experience:** #57 has the approved shared shell, charts, notifications, Settings, and left-docked assistant, but remains Partial until its remaining acceptance checks pass. #29's shared layout is implemented and still awaits signed-in role checks.
3. **Finish chatbot safety and the PM's staff workflow:** #54 is now the active Must-priority delivery: complete conversational registration/editing and safe staff writes before removing its sidebar entry. #54–55 are deployed pilots, not completed capabilities. Verify live model inference, protected manager/restricted-role journeys, report and staff actions, durable staff-write idempotency, privacy, and usage limits. Do not approve or widen use of the separate off-by-default #52 report-note pilot until reviewed.
4. **Maintain database and security gates:** close the remaining #3–4 migration/access work and the relevant #7–8 safeguards as features change. Track applied migrations separately from code and deployment.
5. **Apply quality gates continuously:** use #35, #37, #39, #41, #43, and #56 as applicable to each release; a READY deployment is not proof of a successful user journey.
6. **Keep product documentation usable:** #58 establishes the sequential PM-led team; #59 consolidates current requirements in the PRD and maintains the canonical tracker. Prioritize subsequent Should items from measured bottlenecks and manager feedback.

The forecast review added **#61 (model-quality benchmark)** and **#62 (demand-write authorization)**, and raised **#17 (safe training boundary)** to Must. The 6 November PM decision also raised **#54** to Must for conversational staff registration/editing and eventual sidebar removal. #21 remains the prerequisite for evidence from genuine completed services. The chatbot (#54–55) remains Partial; #52 remains Partial and off by default, with current production enablement not rechecked. Security and test work remains Must because a feature that risks customer data or cannot be verified is not ready for users.

## Must — user value and minimum safe-delivery gates (21)

| # | Improvement | Why Must |
|---|---|---|
| 1 | Make booking and demand updates atomic | Prevent inconsistent operational totals. Already Done. |
| 2 | Prevent concurrent demand recalculation conflicts | Prevent lost or conflicting aggregates. Already Done. |
| 3 | Introduce complete database migrations | Complete work already started so new features have reproducible schema changes. |
| 4 | Verify and restrict Supabase table access | Protect customer and staff data before adding more stored reports. |
| 7 | Strengthen browser security headers | Protect authenticated user sessions and downloads. |
| 8 | Add API request limits and validation | Keep booking and report inputs safe and predictable. |
| 17 | Move training out of web requests | Done 27 November 2026: the mutating web route is removed and retraining stays offline by PM decision. |
| 20 | Create immutable forecast runs | Required to compare a prediction with the eventual actual without rewriting history. |
| 21 | Add prediction-versus-actual tracking | Show managers whether forecasts are useful and meet a stated PRD goal. |
| 61 | Benchmark and calibrate the demand forecast | Choose a model on genuine 7/10-day forecast outcomes, not synthetic demo scores or algorithm fashion. |
| 62 | Enforce least-privilege demand writes | Stop read-only forecast roles from changing operational demand data. |
| 25 | Remove network calls from critical report latency | Make reports dependable even when optional weather or event services lag. |
| 26 | Add a report history feature | Give managers the requested ability to retrieve and compare past reports. |
| 35 | Add real database integration tests | Verify booking correctness, access, and new persisted history with real database behavior. |
| 37 | Add end-to-end tests | Verify the manager's complete booking, forecast, and report journeys. |
| 39 | Repair dependency reproducibility | Ensure value-bearing changes can be built and tested from a clean environment. |
| 41 | Add continuous integration | Keep the essential tests running on each change. |
| 43 | Add deployment smoke tests | Confirm the new manager-facing flows work after release. |
| 54 | Add a restaurant manager chatbot for existing app actions | PM-selected next workflow: finish secure in-chat staff registration/editing, then remove Staff Management from the sidebar without losing other account controls. |
| 56 | Remediate audited frontend dependency vulnerabilities | The patched dependency is in `main` and later production builds; authenticated regression checks and PM acceptance remain before Done. |
| 57 | Implement the approved RFS UI/UX redesign | User-approved dashboard and assistant experience is the next visible product direction; its bell must show real, recipient-scoped notifications, while Reports stays view-only and Settings reuses existing capabilities. Deliver without fabricated data or broken permissions. |

## Should — meaningful next benefits (29)

| # | Improvement | Why Should |
|---|---|---|
| 6 | Standardize safe API errors | Improve recovery and support when a manager's request fails. |
| 9 | Add pagination to list endpoints | Keep report and booking history usable as records grow. |
| 10 | Push filtering and aggregation into PostgreSQL | Speed up manager views when measured data volume warrants it. |
| 11 | Add the necessary database indexes | Target the actual slow queries rather than guessing. |
| 12 | Consolidate dashboard requests | Make the daily planning view faster. |
| 13 | Add frontend query caching and deduplication | Reduce wait time and repeated loading. |
| 15 | Add timeouts and cancellation to the BFF | Avoid long hangs when backend calls fail. |
| 18 | Store model files in durable object storage | Preserve usable forecasts across deployments and instances. |
| 23 | Replace instance-local provider caches | Improve weather/event availability without making it core. |
| 29 | Create a shared dashboard layout | Make navigation and authorization more consistent. |
| 32 | Add runtime response validation | Show safe failures when services disagree on data shape. |
| 33 | Standardize loading, error and empty states | Help users distinguish no data from broken data. |
| 34 | Improve accessibility | Make planning and reports usable by more users. |
| 36 | Add frontend component tests | Protect important forms and tables as features change. |
| 38 | Add API contract tests | Reduce cross-service regressions after the core journeys are covered. |
| 40 | Remove the multiple-lockfile ambiguity | Simplify clean builds once dependency reproducibility is secured. |
| 42 | Make deployment configuration reproducible | Reduce manual release mistakes. |
| 45 | Create a safe rollback strategy | Limit disruption if a release fails. |
| 46 | Add structured logging | Speed up diagnosis of user-visible problems. |
| 47 | Add centralized error monitoring | Detect failures before users repeatedly report them. |
| 48 | Add technical and business metrics | Measure report use, forecast quality, and actual bottlenecks. |
| 49 | Add health and readiness endpoints | Improve diagnosis of unavailable services. |
| 50 | Add provider circuit breakers | Keep optional external failures from spreading. |
| 55 | Design and build the chatbot skeleton | First chatbot implementation milestone; shared entry point, authentication, accessibility, and disabled tool boundary before features. |
| 58 | Establish the PM-led sequential AI delivery team | Improve delivery quality and role clarity for future changes without slowing every small task; the first handoff must prove the workflow. |
| 59 | Audit and refresh project documentation | Give the PM and future specialists four reliable current-state guides—PRD, agents, visual design, and architecture—without losing the canonical tracker or historical release evidence. |
| 60 | Redesign the Add Booking page around stored fields | Remove a false required-name constraint and make the booking workflow match the actual create contract. |
| 63 | Redesign the Staffing Forecast planning page | Make recommended staffing, cost, closure, and role inputs understandable in the manager's daily workflow. |
| 64 | Install the RFS research knowledge base and automatic agent recovery | Keep externally sourced AI/hospitality ideas and PM decisions available across agent sessions; current work is an integration slice, not a verified weekly system. |

## Could — lower-evidence optimization and structure (12)

| # | Improvement | Why Could |
|---|---|---|
| 14 | Reduce authentication database amplification | Optimize after measuring session-query load. |
| 16 | Version the API | Useful before external clients or incompatible route changes. |
| 19 | Add a model registry | Valuable for a mature model lifecycle after durable artifacts exist. |
| 22 | Optimize prediction requests | Optimize only after latency measurements identify a bottleneck. |
| 24 | Fetch independent providers concurrently | Improve optional event discovery after core reliability work. |
| 27 | Make the tenancy decision explicit | The PRD already excludes multi-site use; formalize it if onboarding scope changes. |
| 30 | Break large frontend files into focused components | Improve maintainability without changing behavior. |
| 31 | Introduce TypeScript incrementally | Reduce type errors after API contracts are stabilized. |
| 44 | Align deployment regions | Revisit when measured cross-region latency warrants a move. |
| 51 | Automate manager briefings and alerts | Future scheduled, opt-in summaries after forecast-versus-actual exists; distinct from #57's approved event-driven in-app notification inbox. |
| 52 | Add AI-assisted report explanations | The off-by-default pilot is Partial, but the user now prefers a chatbot that performs existing manager workflows. Revisit as an optional chat capability after quality and cost review. |
| 53 | Pilot a low-code external integration | Could remove custom integration code when a specific external workflow is requested. |

## Won't for now — explicitly deferred or outside current scope (2)

| # | Improvement | Why not now / revisit trigger |
|---|---|---|
| 5 | Verify login throttling and account protection in production | The user declined further work on this item on 2026-10-23. Existing protections remain deployed; live `429`/`Retry-After` and recovery are unverified. Reopen if requested or if login issues appear. |
| 28 | Separate global identity from restaurant membership | Multi-restaurant administration is outside the current PRD. Revisit only if item 27 changes the tenancy decision. |

Item 5 is Deferred in the tracker and, by PM choice, omitted from Trello; item 28 remains Open because its trigger is conditional rather than a user decision to stop work.
