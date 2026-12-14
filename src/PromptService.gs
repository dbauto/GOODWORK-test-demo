/**
 * PromptService.gs — prompts for the AI provider. Prompts contain NO business rules;
 * policy results are passed in as already-computed facts.
 */
var PromptService = (function () {

  var GUARD = 'You assist Paula, the Scheduling Lead at Sol y Lengua (online language classes). ' +
    'You never send emails, never change schedules or credits, and never claim a change has been made. ' +
    'Do not invent students, sessions, prices or policies. Reply with ONE JSON object only, no prose, no code fences.';

  function classification(email) {
    var schema = {
      primaryIntent: ClassificationService.INTENTS.join('|'),
      additionalIntents: ['intent'],
      language: 'en|es',
      existingSessionRef: { date: 'YYYY-MM-DD|null', time: 'HH:MM (24h)|null', hourHint: 'number 0-11 if time given without am/pm, else null', rangeStart: 'YYYY-MM-DD|null', rangeEnd: 'YYYY-MM-DD|null', text: 'verbatim phrase' },
      requestedDate: 'YYYY-MM-DD|null', requestedTime: 'HH:MM|null',
      requestedWindow: { start: 'YYYY-MM-DD', end: 'YYYY-MM-DD', label: 'string' },
      historicalRef: { date: 'YYYY-MM-DD', text: 'verbatim' },
      reason: 'verbatim reason from the email or empty', context: 'short note', missingInformation: ['string'],
      withdrawn: 'boolean', automaticReply: 'boolean', humanDecisionRequired: 'boolean',
      emergencySignals: ['string'], ambiguities: ['string'], assumptions: ['string']
    };
    var p = U.etParts(email.receivedAt);
    return {
      system: GUARD + ' Task: classify a scheduling email and extract details. Resolve relative dates against the received timestamp (America/New_York). ' +
        'Use null when unknown. List every ambiguity. Use existingSessionRef for the class being changed/cancelled, requestedDate/Time for a new slot. ' +
        'Schema: ' + JSON.stringify(schema),
      user: 'Received: ' + U.DAYS[p.dow] + ' ' + p.key + ' ' + U.pad(p.h) + ':' + U.pad(p.mi) + ' ET\nFrom: ' + email.fromEmail + '\n---\n' + email.body
    };
  }

  function suggestion(analysis, rec) {
    var facts = {
      intent: analysis.classification.primaryIntent, additionalIntents: analysis.classification.additionalIntents,
      identity: analysis.identity.status, policyOutcome: analysis.policy.outcome,
      checks: analysis.policy.checks.map(function (c) { return c.label + ': ' + c.status + ' — ' + c.detail; }),
      creditImpact: analysis.policy.creditImpact, permittedActions: rec.candidates
    };
    return {
      system: GUARD + ' Task: given deterministic policy results, choose the most helpful next step for Paula from permittedActions only, and write a 1–2 sentence summary. ' +
        'Schema: {"primaryActionKey": one of permittedActions, "summary": string, "rationale": string}',
      user: JSON.stringify(facts)
    };
  }

  function draft(analysis, stage, language, base, outcome) {
    var st = analysis.context && analysis.context.student;
    var facts = {
      stage: stage, language: language, studentFirstName: st ? st.name.split(' ')[0] : null, coach: st ? st.coach : null,
      intent: analysis.classification.primaryIntent, suggestedAction: analysis.recommendation.primaryKey,
      policyOutcome: analysis.policy.outcome, alternatives: (analysis.policy.alternatives || []).map(function (a) { return a.label; }),
      affectedSessions: (analysis.policy.affectedSessions || []).map(function (a) { return a.label; }),
      confirmedOutcome: outcome || null, templateDraft: base
    };
    return {
      system: GUARD + ' Task: write the email reply Paula will review and send manually. ' +
        (stage === 'INITIAL' ? 'This is an INITIAL draft: do NOT state that anything has been cancelled, moved, booked or credited; explain options or that Paula will confirm. ' :
          'This is a FINAL draft: state only the outcome in confirmedOutcome; if executionStatus is not Completed, do not claim success. ') +
        'Keep it warm, concise, sign as Paula. Schema: {"text": string}',
      user: JSON.stringify(facts)
    };
  }

  function revise(text, instruction, language) {
    return {
      system: GUARD + ' Task: revise the draft email. Keep all facts unchanged; do not add new commitments or completion claims. Schema: {"text": string}',
      user: JSON.stringify({ instruction: instruction, language: language, draft: text })
    };
  }

  return { classification: classification, suggestion: suggestion, draft: draft, revise: revise };
})();
