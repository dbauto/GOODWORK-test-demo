# Sol y Lengua — Scheduling Inbox Assistant

A human-in-the-loop Google Apps Script web app that cuts Paula's manual email workload without letting AI act on its own.

> **AI suggests. Rules validate. Paula approves and executes.**
> The app never sends email and never writes to Front, Retool or Zoho.

> **Live demo:** https://dbauto.github.io/goodwork-test-demo/ (browser preview, synthetic data, no Google services)

---

## 1. What's in the box

```
src/                      ← everything Apps Script needs (copy or `clasp push`)
  appsscript.json
  Code.gs                 web app entry, whitelisted api() router, shared utils
  Auth.gs                 users & roles (Administrator / Scheduling Lead / Viewer)
  ConfigService.gs        operating mode, policy storage, versioning, validation
  SheetService.gs         Sheets data layer (in-memory backend for preview/tests)
  IntegrationService.gs   integration config, masked secrets, read-only tests
  FrontService.gs         Front adapter (GET only)
  RetoolService.gs        Retool adapter (test only — endpoints pending Mateo)
  ZohoService.gs          Zoho adapter (OAuth refresh + test only)
  AIService.gs            AI provider adapter (Anthropic), budget, usage
  PromptService.gs        prompts (no business rules inside)
  ClassificationService.gs intent + detail extraction, schema validation
  IdentityService.gs      exact normalised email matching
  DataService.gs          per-student record retrieval with source/freshness
  PolicyEngine.gs         deterministic notice, policy and credit calculations
  RecommendationService.gs suggested-action cards
  ReplyService.gs         initial/final drafts, revisions, completion-claim validator
  ReviewService.gs        checkpoints 1–3, approvals, invalidation
  ExecutionService.gs     manual execution checklist & outcome
  WorkflowService.gs      orchestration, state machine, related-message context
  AuditService.gs         activity/error logs with secret sanitisation
  TestService.gs          Test Center runs & comparisons
  Setup.gs                idempotent DB init + synthetic dataset
  Index.html / Styles.html / Components.html / Scripts.html
preview/shims.js          Apps Script service shims for the browser preview
tools/                    Node harness, test runner, preview builder
dist/preview.html         working browser preview (same code, in-memory data)
docs/test-evidence.csv    exported Test Center run
shots/                    screenshots from the preview
```

## 2. Deployment (Apps Script)

1. Create a new Google Sheet (it becomes the database) → **Extensions → Apps Script**.
   *Container-bound is simplest; a standalone script also works — it creates a spreadsheet on first run and stores its ID in Script Properties.*
2. Copy every file from `src/` into the project (`.gs` as Script files, `.html` as HTML files, replace `appsscript.json` — enable "Show appsscript.json" in Project Settings).
   Or with clasp: `clasp create --type sheets --rootDir src` then `clasp push`.
3. In the editor run **`initDatabase`** once and accept the authorisation prompt (Sheets, external requests, user email).
   It creates 20 tabs with headers, seeds the sample policy, the synthetic dataset and the reference test labels. It is idempotent: existing data is never overwritten.
4. **Deploy → New deployment → Web app.** Execute as **Me**; access **Only myself** or **your domain**. Open the URL.
5. The first user to open the app becomes *Administrator + Scheduling Lead*. Add Paula and others in the `Users` tab (`email`, `name`, `roles` = comma-separated, `active` = TRUE).
6. Restrict editor access to the script project: Script Properties hold credentials.

> `Session.getActiveUser()` only returns other users' emails inside the same Google Workspace domain. For consumer accounts everyone appears as the deploying user — use a domain deployment for real role separation.

## 3. Using it (Paula's flow)

1. **Scheduling Inbox → Process all unprocessed** (duplicate message IDs and already-processed emails are skipped).
2. Select an email. Centre pane: the original email, unaltered, plus other messages from the same sender (flagged as inferred — the sample has no thread metadata).
3. Right pane tabs: **Summary → Student → Policy → Actions → Reply → Activity**.
   * **Checkpoint 1** (Summary): confirm student, affected session, intent and interpretation; or *Correct student*, *Reject match*, *Request clarification*.
   * **Checkpoint 2** (Actions): approve / approve exception / edit / reject / clarify / escalate / confirm no action. Only internal status changes.
   * **Manual execution**: Paula works in Retool/Zoho/WhatsApp, ticks the checklist and records the real outcome (Completed / Failed / …).
   * **Checkpoint 3** (Reply): generate the **final** draft from the recorded outcome, edit, approve, copy, send from Front, then *I sent it manually*.
4. Any material change (student, session, policy version, action, draft) invalidates earlier approvals. Policy edits mark open, unapproved requests **stale** until re-evaluated.

## 4. AI provider configuration

*AI Configuration* page (Administrator):

| Field | Notes |
|---|---|
| Provider | **Anthropic** is implemented. OpenAI, Gemini, Custom are shown as *Not implemented*. |
| Model identifier | Any current model id from the provider's docs. |
| API key | Stored in Script Properties only; shown masked; never returned to the browser, logged or exported. |
| Max output tokens, retry limit, monthly budget, token prices | Budget blocks calls once the month's estimated cost reaches it. |

Then **Save → Test AI connection → Enable provider** (enable is refused until a real test succeeds).
With AI enabled: classification, an AI annotation of the rule-permitted actions, and drafts/revisions come from the model. Every output is schema-validated; invalid output is logged (`AI_OUTPUT_VALIDATION_FAILED`) and the deterministic path is used. AI may only pick among actions the rules permit, and drafts that claim a completed change are rejected.

Without AI the app runs in a clearly labelled **deterministic demonstration mode** (rules + templates — never presented as AI output).

Production: use a company-owned account controlled by Mateo, and tick the confirmation under *Settings*.

## 5. Integration configuration

*Integrations* page (Administrator): Front, Retool, Zoho, Google Sheets, Custom API. Each has *Configure*, *Test connection*, *Disable* and *Clear credentials*.

* All traffic goes through one GET-only HTTPS helper (`IntegrationService.safeGet`). The single exception is Zoho's OAuth token refresh (`POST accounts.zoho.*/oauth/v2/token`), which reads a token and changes no data.
* Status is **Connected** only after a real successful request; failures map to *Authentication failed / Permission denied / Connection timeout / Invalid configuration*.
* Custom API hosts must be on the administrator's approved-host list; headers/mappings may not contain secrets.
* **Connected Mode** stays locked until Front + one data source + AI are verified, the company account is confirmed, and the admin types `ENABLE CONNECTED MODE`. It will currently stay locked anyway, because the Retool/Zoho data adapters need Mateo's endpoints and field mappings (see Limitations).

## 6. Test execution

* **In the app:** *Test Center → Run all ten emails.* Expected labels are editable and stored separately (`TestExpectedResults`); the engine never reads them. Runs are dry analyses that leave request state alone; every run is kept; results can be annotated (issue / corrective action) and exported as CSV.
* **From the command line** (Node 18+):
  ```
  node tools/run-tests.js "My run" --workflow
  ```
  Runs the ten emails plus an end-to-end workflow check (happy path, failed execution, a blocked false-success draft, identity correction, a policy change making requests stale, and duplicate processing).
* `node tools/build-preview.js` rebuilds `dist/preview.html`.

### Results so far (deterministic demo extractor)

| # | Sender | Intent | Notice | Suggested action |
|---|---|---|---|---|
| 1 | Linda | Rescheduling (late, emergency) | 2h 20m | Retain booking — withdrawn by Email 8 |
| 2 | Gary | Rescheduling | 117h 45m | Review policy exception (2/2 reschedules used; Camila free Thu 17 10 AM) |
| 3 | Susan | Immersion inquiry + package completion | — | Route package inquiry (no prices invented) |
| 4 | Robert | Cancellation ×2 + credit inquiry | 158h 30m; 326h 30m | Cancel both, propose +2 credits (8 → 10, proposal) |
| 5 | Margaret (ES) | Rescheduling, window "next week" | 129h 50m | Offer Camila Mon 14 4 PM / Thu 17 10 AM — Spanish draft |
| 6 | Helen & Tom | Couple-session inquiry | 174h 15m | Review policy exception (couple policy unconfirmed) |
| 7 | Jim (unknown) | Rescheduling | — | Request clarification — identity blocked, no name guess |
| 8 | Linda | Withdrawal | 1h 59m | Retain existing booking |
| 9 | Gary | Credit dispute | — | Investigate ("last Wednesday" flagged as Dec 9 vs Dec 2) |
| 10 | Helen | Automatic reply | — | No action |

10/10 matched the reference labels. **Note on independence:** the reference labels were written from the handbook by the same developer who wrote the rules, in the same session, so this shows internal consistency, not an independent check. Paula or Mateo should edit the expected labels in the Test Center and rerun.
Defects found and fixed during workflow testing (not by the label comparison): a missing state transition (failed execution → holding reply), an over-broad "<48h" urgency flag on inquiries, and a preview-build bug that corrupted script text.

## 7. Known limitations

* **Not live-tested against real services.** No Front, Retool, Zoho or AI credentials were available. Apps Script–specific code paths (SpreadsheetApp, UrlFetchApp, LockService) were checked by reading the code only; all logic was run through the Node harness and the browser preview with in-memory shims.
* **Retool / Zoho data retrieval is not implemented** — only connection tests. Endpoints, scopes and field mappings need Mateo's confirmation. Front inbox import is written but untested.
* **Google Sheets refresh frequency is unknown**, so Sheets-sourced values are always labelled "freshness unknown".
* **Deterministic extractor** is tuned to scheduling phrasing in English/Spanish and the sample; unfamiliar wording falls to *Other / unclear*. Real usage should use the AI extractor (validated) with the rules as fallback.
* Relative dates are resolved in the business timezone with flagged ambiguities ("next Thursday", "last Wednesday", hours without AM/PM).
* **Conversation threading** is inferred from sender + content (e.g. Email 8 withdraws Email 1). No thread IDs exist in the sample.
* Apps Script `UrlFetchApp` has no per-request timeout; the configured timeout is advisory.
* Script Properties are adequate for a restricted prototype only; production needs stronger secret management.
* Sheets as a database suits prototype volumes (hundreds of requests), not production scale.
* The UI targets desktop/laptop; under 1100 px the centre pane collapses (the original email stays visible in the Reply tab).
* Icons load from jsDelivr (Lucide); without that CDN the UI works but shows no icons.

## 8. Assumptions

* Scheduling Lead's "week" = Monday–Sunday; "next week" from Thu Dec 10 = Dec 14–20.
* A reschedule is a move of the booked credit (0 change); a late reschedule = late cancellation (credit consumed, not deducted twice) and the replacement booking would take a new credit.
* "Remaining credits" = unbooked credits on the package (booked classes already took theirs).
* Hours without AM/PM for requested slots: 7–11 → AM, 12–6 → PM (flagged).
* Coach availability lists open slots for the student's assigned coach only.
