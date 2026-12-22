# Current production checks

The active gate checks the candidate commit, shared request controls, signed intake, four customer URL formats, retired routes, WORKS and Git integrity. The runner separately reads the dedicated public entry points and retired records endpoint. The exact historical validators listed in retired-validators.json remain in Git for reference only. New validators run by default.

## Historical record before the dedicated release

# PAUI-138 historical browser suite migration

The unflagged `tests/browser/pa-est-006-preview.cjs` and historical failures remain intact. Its full result on the old baseline does not establish a current-candidate pass. PAUI-133 replaces the old payment accumulation and combined payment/closure workflow; PAUI-137 keeps existing refund storage unknown. The mandatory validators in `paui138-ci-gate.cjs` run in the same security-check invocation and must all pass for the exact checked-out commit.

| Historical expectation | Classification | Mandatory current evidence or limitation |
|---|---|---|
| Widths, zoom, confirmation preview and customer frame | Retained | `validate-ara-paui132-confirmation-preview.cjs` runs the unchanged original preview section. |
| Owner checkbox, final dialog, Escape/back, focus return | Retained | Same original preview section. |
| Preview/refresh/final dialog cause no mutation; double click creates one dialog; visible error | Retained | Same original preview section. |
| Same-tab Desk, case-switch cancellation, issue without dispatch | Retained | Same original preview section. |
| Issued preview, replacement preparation, active-token count, unresolved delivery protection, read-only access | Retained | Same original preview section. |
| Prepayment, split amounts, correction as new ordinary operations; automatic remaining balance; combined payment and closure | Withdrawn by PAUI-133 | Historical source and baseline evidence are preserved. This is not a current requirement or a historical-suite PASS. |
| Existing prepayment and correction rows stay intact, protected and case-bound | Replaced | `validate-ara-paui132-legacy-ledger.cjs`, `validate-ara-paui132-legacy-evidence.cjs`, and full-browser legacy-history scenarios. |
| Overpayment/underpayment unresolved; no fabricated payment; closure guarded | Replaced | `validate-ara-paui132-overpay-history.cjs`, payment-basis and closure scenarios in the full-browser validator. |
| Payment confirmation, cancellation, later correction and business completion | Replaced | Full-browser payment and legacy-history scenarios, plus `validate-ara-paui132-legacy-settlement-hold.cjs`. Confirmation and completion are separate. |
| Older payment response and audit error cannot overwrite newer readback | Replaced | Full-browser `--paui134-read-race` verifies the actual current payment and closure-audit displays. |
| Preview authority cannot be reused after changing content | Replaced | `validate-ara-paui133-commercial-preview-binding.cjs` and the atomic validator. |
| Estimate PDF delivery, revised estimate and both original bytes | Replaced | Full-browser estimate-revision scenario checks both source records and synthetic delivery bytes. |
| Another case cannot dispatch an outbox job | Replaced | Full-browser formal/estimate scenarios and the invoice outbox regression. |
| Invoice MIME attachment bytes, provider record, payment and closure | Replaced | Full-browser `--paui137-invoice-mime` uses real MIME construction and a synthetic provider. |
| Estimate delivery UNKNOWN prevents resend after reload | Replaced | Full-browser estimate UNKNOWN scenario. |
| Authorization, separate cases, lost response and retries | Retained or replaced | Mandatory drafts, atomic, outbox, legacy HTTP and full-browser validators. |
| Revoked formal preview cannot cause a later issue or delivery | Added by PAUI-136 | Mandatory full-browser two-tab/revocation and atomic/preview-binding validators. |
| Real Gmail delivery/readback, live DB migration, real refund compatibility | Unverified | Isolated results are not evidence of production state. No production action is authorized by this migration. |

The gate rejects missing, failed, duplicated or wrong-candidate validator evidence. It records the current workflow result separately as `PAUI138_CI_COVERAGE.json`; it never labels the unflagged historical suite as passed on the current candidate.
