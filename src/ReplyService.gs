/**
 * ReplyService.gs — draft generation (INITIAL / FINAL), revision and validation.
 * There is NO send function anywhere in this application. Paula copies the approved
 * text and sends it from Front herself.
 */
var ReplyService = (function () {

  var CLAIM_EN = /\b(has|have) been (cancel+ed|moved|rescheduled|booked|credited|returned|refunded|added|changed)\b|\bI(?:'ve| have) (cancel+ed|moved|rescheduled|booked|credited|returned|refunded|added|changed)\b|\b(is|are) now (booked|scheduled|cancel+ed|moved)\b|\ball set\b/i;
  var CLAIM_ES = /\b(ha|han) sido (cancelad|cambiad|movid|reservad|reembolsad|devuelt)\w*|\b(he|hemos) (cancelado|cambiado|movido|reservado|devuelto|reembolsado)\b|\bya est[aá]n? (cambiad|reservad|cancelad)\w*/i;

  function hasClaim(text) { return CLAIM_EN.test(text) || CLAIM_ES.test(text); }

  function validate(text, stage, execStatus) {
    var errors = [], warnings = [];
    if (!String(text || '').trim()) errors.push('Draft is empty.');
    var claimsAllowed = stage === 'FINAL' && execStatus === 'Completed';
    if (hasClaim(text) && !claimsAllowed) {
      errors.push(stage === 'INITIAL' ? 'Initial draft claims a completed change — not allowed before Paula confirms execution.' : 'Draft claims a completed change but execution is not confirmed as Completed.');
    }
    if (/\$\s?\d|€\s?\d|\d+\s?(usd|dollars|euros)\b/i.test(text)) warnings.push('Draft mentions a price — verify against approved pricing (none in assistant data).');
    if (/\[[A-Z ]+\]/.test(text)) warnings.push('Draft still contains placeholders to fill in.');
    return { ok: errors.length === 0, errors: errors, warnings: warnings, checkedAt: U.nowIso() };
  }

  // ---------------------------------------------------------------- templates
  function hi(d, lang) { return lang === 'es' ? 'Hola' + (d.first ? ' ' + d.first : '') + ',' : 'Hi' + (d.first ? ' ' + d.first : '') + ','; }
  function bye(lang) { return lang === 'es' ? 'Un saludo,\nPaula\nSol y Lengua' : 'Best,\nPaula\nSol y Lengua'; }
  function list(items) { return items.map(function (x) { return '• ' + x; }).join('\n'); }

  function data(a, lang) {
    var st = a.context && a.context.student;
    var pol = a.policy;
    return {
      first: st ? st.name.split(' ')[0].replace(/^Helen$/, 'Helen') : '',
      coach: st ? st.coach : '',
      credits: st ? st.credits : null,
      sessions: (pol.affectedSessions || []).map(function (s) { return U.fmtLong(s.start, lang); }),
      requested: pol.requestedSlot ? U.fmtLong(pol.requestedSlot.start, lang) : '',
      alts: (pol.alternatives || []).map(function (x) { return U.fmtLong(x.start, lang); }),
      notices: pol.notices || [],
      credit: pol.creditImpact,
      maxR: pol.policySnapshot ? pol.policySnapshot.maxReschedules : 2,
      creditInquiry: !!pol.flags.creditInquiry,
      superseded: !!pol.flags.superseded,
      identityBlocked: !!pol.flags.identityBlocked,
      duplicate: !!pol.flags.duplicate,
      emergency: !!pol.flags.emergency,
      window: a.classification.requestedWindow,
      sender: a.identity.senderEmail
    };
  }

  function initialText(a, lang) {
    var d = data(a, lang), es = lang === 'es', key = a.recommendation.primaryKey, I = a.classification.primaryIntent;
    var L = [];
    if (key === 'NO_ACTION' && a.classification.automaticReply) return '';
    L.push(hi(d, lang), '');
    switch (key) {
      case 'REQUEST_CLARIFICATION':
        if (d.identityBlocked) {
          L.push(es ? 'Gracias por tu mensaje. No he podido encontrar una cuenta de estudiante asociada a esta dirección de correo.' : 'Thanks for your message. I couldn\'t find a student account linked to this email address.');
          L.push(es ? '¿Podrías responder con el correo con el que te registraste (o tu nombre completo y el nombre de tu coach), y la fecha y hora de la clase a la que te refieres? En cuanto lo confirme, te escribo con las opciones.' : 'Could you reply with the email address you registered with (or your full name and your coach\'s name), plus the date and time of the class you mean? As soon as I\'ve confirmed your details, I\'ll get back to you with options.');
        } else {
          L.push(es ? 'Gracias por tu mensaje. Para ayudarte necesito un par de detalles más:' : 'Thanks for your message. To help, I need a couple more details:');
          L.push(list(a.classification.missingInformation.length ? a.classification.missingInformation : [es ? 'La clase a la que te refieres (fecha y hora)' : 'Which class you mean (date and time)']));
        }
        break;
      case 'RETAIN_BOOKING':
        L.push(es ? '¡No te preocupes, gracias por avisar! Tu clase del ' + (d.sessions[0] || '') + ' con ' + d.coach + ' sigue en pie como estaba.' : 'No problem at all — thanks for letting me know! Your class on ' + (d.sessions[0] || 'the scheduled date') + ' with ' + d.coach + ' stays as scheduled.');
        L.push(es ? '¡Nos vemos en clase!' : 'See you in class!');
        break;
      case 'APPROVE_RESCHEDULE':
        L.push(es ? 'Gracias por avisar con tiempo. Tu clase del ' + d.sessions[0] + ' se puede pasar al ' + d.requested + ' con ' + d.coach + '.' : 'Thanks for the notice. Your class on ' + d.sessions[0] + ' can be moved to ' + d.requested + ' with ' + d.coach + '.');
        L.push(es ? 'Estoy confirmando el cambio y te escribo en cuanto esté hecho.' : 'I\'m confirming the change now and will write again once it\'s done.');
        break;
      case 'OFFER_ALTERNATIVE':
        if (d.duplicate) L.push(es ? 'Ya tienes una clase reservada el ' + d.requested + ', así que no puedo usar ese horario para el cambio.' : 'You already have a class booked on ' + d.requested + ', so I can\'t use that time for the change.');
        else if (a.policy.requestedSlot && !a.policy.requestedSlot.available) L.push(es ? d.coach + ' no tiene disponible el ' + d.requested + '.' : d.coach + ' isn\'t available on ' + d.requested + '.');
        else L.push(es ? 'Claro, podemos buscar otro día para tu clase del ' + d.sessions[0] + '.' : 'Of course — we can find another day for your class on ' + d.sessions[0] + '.');
        if (d.alts.length) {
          L.push(es ? 'Estos son los horarios disponibles de ' + d.coach + ':' : 'Here are the times ' + d.coach + ' has open:');
          L.push(list(d.alts));
          L.push(es ? '¿Cuál te viene mejor? En cuanto me digas, lo confirmo y te aviso.' : 'Which works best for you? Once you let me know, I\'ll confirm it and get back to you.');
        } else L.push(es ? 'Ahora mismo no veo huecos libres; ¿qué otros días y horas te vendrían bien?' : 'I don\'t see open times right now — which other days and times would work for you?');
        break;
      case 'REVIEW_POLICY_EXCEPTION':
        if (a.policy.flags.coupleDecision) {
          L.push(es ? 'Gracias por preguntar. Estoy confirmando cómo funciona la asistencia de una sola persona en las clases de pareja y si usa un crédito, y te respondo antes de tu clase del ' + d.sessions[0] + '.' : 'Thanks for checking. I\'m confirming how solo attendance works for couple classes and whether it uses a credit, and I\'ll get back to you before your class on ' + (d.sessions[0] || 'the scheduled date') + '.');
        } else if (a.policy.flags.lateReschedule) {
          L.push(es ? 'Siento mucho lo ocurrido y espero que todo esté bien. Estoy revisando tu solicitud y te escribo enseguida con lo que podemos hacer.' : 'I\'m so sorry to hear that, and I hope everything is OK. I\'m reviewing your request and will get back to you shortly with what we can do.');
        } else {
          L.push(es ? 'Gracias por tu mensaje. Ya has usado los ' + d.maxR + ' cambios de horario incluidos en tu paquete, así que necesito revisar esta solicitud. Te escribo pronto con lo que podemos hacer.' : 'Thanks for your message. You\'ve already used the ' + d.maxR + ' reschedules included in your package, so I need to review this request. I\'ll get back to you shortly with what we can do.');
        }
        break;
      case 'RETAIN_CONSUMED_CREDIT':
        L.push(es ? 'Gracias por avisar. Como faltan menos de 24 horas para la clase, según nuestra política cuenta como cancelación tardía y el crédito se utiliza. Estoy revisándolo y te confirmo los siguientes pasos.' : 'Thanks for letting me know. Because the class is less than 24 hours away, our policy treats this as a late cancellation and the class credit is used. I\'m reviewing it and will confirm next steps.');
        break;
      case 'CANCEL_SESSIONS':
        L.push(es ? 'Gracias por avisar con antelación. He recibido tu solicitud para cancelar estas clases:' : 'Thanks for letting me know in advance. I\'ve received your request to cancel these classes:');
        L.push(list(d.sessions));
        if (d.credit && d.credit.adjustment > 0) L.push(es ? 'Como se avisó con más de 24 horas, el crédito de cada clase cumple los requisitos para devolverse. Te confirmo en cuanto estén procesadas.' : 'Since you gave more than 24 hours\' notice, the credit for each class is eligible to be returned. I\'ll confirm once they\'re processed.');
        if (d.credit && d.credit.perSession && d.credit.perSession.some(function (p) { return !p.timely; })) L.push(es ? 'Una o más clases tienen menos de 24 horas de aviso; en esos casos el crédito se utiliza según la política.' : 'One or more of these classes are less than 24 hours away; under our policy those credits are used.');
        break;
      case 'INVESTIGATE_CREDIT_DISPUTE':
        L.push(es ? 'Siento mucho el problema con el enlace de Zoom; entiendo lo frustrante que es. Estoy revisando lo que pasó con esa clase y te escribo sobre el crédito en cuanto lo haya comprobado.' : 'I\'m really sorry about the trouble with the Zoom link — I know how frustrating that is. I\'m looking into what happened with that class and will follow up about the credit once I\'ve checked.');
        break;
      case 'ROUTE_PACKAGE_INQUIRY':
        if (a.classification.primaryIntent === 'immersion_inquiry') {
          L.push(es ? '¡Qué alegría saber que has disfrutado tanto tus clases con ' + d.coach + '!' : 'It\'s so lovely to hear you\'ve enjoyed your classes with ' + d.coach + '!');
          L.push(es ? 'Voy a reunir la información sobre una inmersión en Oaxaca en marzo, incluyendo cómo funciona y el precio, y te la envío en breve.' : 'I\'ll put together information about an immersion in Oaxaca in March — what it involves and the pricing — and send it over shortly.');
        } else L.push(es ? 'Gracias por tu pregunta sobre los paquetes. Te envío la información en breve.' : 'Thanks for asking about packages — I\'ll send the details shortly.');
        break;
      default:
        L.push(es ? 'Gracias por tu mensaje. Lo estoy revisando y te escribo pronto.' : 'Thanks for your message. I\'m looking into it and will get back to you soon.');
    }
    if (d.creditInquiry && d.credits != null) {
      L.push(es ? 'Sobre tus clases restantes: te confirmo el saldo actualizado junto con el resto de cambios.' : 'About your remaining classes: I\'ll confirm your up-to-date balance together with the changes.');
    }
    L.push('', bye(lang));
    return L.join('\n');
  }

  function finalText(a, review, lang) {
    var d = data(a, lang), es = lang === 'es';
    var dec = review.decision || {};
    var ex = review.execution || {};
    var out = ex.outcome || {};
    var key = (dec.editedAction && dec.editedAction.key) || a.recommendation.primaryKey;
    var L = [hi(d, lang), ''];
    var completed = ex.status === 'Completed';
    var actualWhen = out.actualSessionStart ? U.fmtLong(out.actualSessionStart, lang) : '';
    var adj = out.actualCreditAdjustment;

    if (dec.decision === 'reject') {
      L.push(es ? 'He revisado tu solicitud y, lamentablemente, no podemos hacer este cambio según la política de tu paquete.' : 'I\'ve reviewed your request and unfortunately we\'re not able to make this change under your package policy.');
      if (d.sessions[0]) L.push(es ? 'Tu clase del ' + d.sessions[0] + ' sigue reservada.' : 'Your class on ' + d.sessions[0] + ' remains booked.');
      if (dec.note) L.push(dec.note);
    } else if (dec.decision === 'clarify') {
      return initialTextFor('REQUEST_CLARIFICATION', a, lang);
    } else if (key === 'RETAIN_BOOKING' || key === 'NO_ACTION') {
      L.push(es ? '¡Perfecto, gracias por avisar! Tu clase del ' + (d.sessions[0] || '') + ' con ' + d.coach + ' sigue en pie.' : 'Perfect — thanks for letting me know! Your class on ' + (d.sessions[0] || 'the scheduled date') + ' with ' + d.coach + ' is still on.');
    } else if (key === 'ROUTE_PACKAGE_INQUIRY' || key === 'OFFER_ALTERNATIVE' || key === 'REQUEST_CLARIFICATION') {
      return initialTextFor(key, a, lang);
    } else if (!completed) {
      L.push(es ? 'Gracias por tu paciencia. Sigo trabajando en tu solicitud y todavía no está confirmada; te escribo en cuanto esté resuelta.' : 'Thanks for your patience. I\'m still working on your request and it isn\'t confirmed yet — I\'ll write again as soon as it\'s sorted.');
    } else if (key === 'CANCEL_SESSIONS' || key === 'RETURN_CREDITS') {
      L.push(es ? 'Tus clases han sido canceladas:' : 'Your classes have been cancelled:');
      L.push(list(d.sessions));
      if (adj) L.push(es ? 'Se han devuelto ' + adj + ' crédito(s) a tu paquete.' : adj + ' credit(s) have been returned to your package.');
      if (out.verifiedBalance != null && out.verifiedBalance !== '') L.push(es ? 'Tienes ' + out.verifiedBalance + ' clases disponibles.' : 'You now have ' + out.verifiedBalance + ' classes remaining.');
      L.push(es ? '¡Buen viaje!' : 'Have a wonderful trip!');
    } else if (key === 'INVESTIGATE_CREDIT_DISPUTE') {
      if (adj > 0) L.push(es ? 'He revisado lo que pasó y te he devuelto el crédito de esa clase. Disculpa de nuevo las molestias.' : 'I\'ve looked into what happened and have credited that class back to you. Sorry again for the trouble.');
      else L.push(es ? 'He revisado lo que pasó con esa clase. ' + (out.notes || '') : 'I\'ve looked into what happened with that class. ' + (out.notes || ''));
    } else {
      L.push(es ? 'Tu clase ha sido cambiada' + (actualWhen ? ' al ' + actualWhen : '') + (d.coach ? ' con ' + d.coach : '') + '.' : 'Your class has been moved' + (actualWhen ? ' to ' + actualWhen : '') + (d.coach ? ' with ' + d.coach : '') + '.');
      if (adj) L.push(es ? 'Ajuste de créditos: ' + adj + '.' : 'Credit adjustment: ' + adj + '.');
    }
    L.push('', bye(lang));
    return L.join('\n');
  }

  function initialTextFor(key, a, lang) {
    var copy = U.clone(a);
    copy.recommendation.primaryKey = key;
    return initialText(copy, lang);
  }

  // ---------------------------------------------------------------- deterministic revisions
  function reviseDeterministic(text, instruction, lang) {
    var es = lang === 'es';
    var lines = text.split('\n');
    if (instruction === 'concise') {
      var filler = /^(thanks for (your message|the notice|letting me know)[^.]*\.\s*)|^(gracias por (tu mensaje|avisar)[^.]*\.\s*)/i;
      return lines.map(function (l) { return l.replace(filler, ''); }).filter(function (l, i, arr) { return !(l === '' && arr[i - 1] === ''); }).join('\n').replace(/\n{3,}/g, '\n\n');
    }
    if (instruction === 'empathetic') {
      var add = es ? 'Entiendo perfectamente y gracias por contármelo.' : 'I completely understand, and thank you for letting me know.';
      if (text.indexOf(add) >= 0) return text;
      lines.splice(2, 0, add);
      return lines.join('\n');
    }
    if (instruction === 'professional') {
      return text.replace(/^Hi (\w+),/m, 'Dear $1,').replace(/^Hola (\w+),/m, 'Estimado/a $1:').replace(/^Best,$/m, 'Kind regards,').replace(/^Un saludo,$/m, 'Saludos cordiales,')
        .replace(/No problem at all — /, '').replace(/!/g, '.');
    }
    return text;
  }

  // ---------------------------------------------------------------- persistence
  function drafts(requestId) {
    return SheetService.getAll('Drafts').filter(function (d) { return d.requestId === requestId; }).sort(function (x, y) { return x.version - y.version; });
  }
  function current(requestId) {
    var ds = drafts(requestId).filter(function (d) { return d.valid; });
    return ds.length ? ds[ds.length - 1] : null;
  }

  function invalidateAll(requestId, reason) {
    drafts(requestId).forEach(function (d) { if (d.valid) SheetService.update('Drafts', d.draftId, { valid: false, invalidatedReason: reason }); });
  }

  function store(req, stage, lang, text, source, user) {
    var review = req.reviewJson || {};
    var execStatus = review.execution && review.execution.status;
    var v = validate(text, stage, execStatus);
    var prev = drafts(req.requestId);
    invalidateAll(req.requestId, 'Superseded by a newer draft');
    var row = {
      draftId: U.uuid('DRF'), requestId: req.requestId, version: (prev.length ? prev[prev.length - 1].version : 0) + 1, stage: stage, language: lang,
      text: text, source: source, createdAt: U.nowIso(), createdBy: (user && user.email) || 'system', approved: false, approvedBy: '', approvedAt: '',
      valid: true, invalidatedReason: '', basisHash: ReviewService.basisHash(req), validationJson: v
    };
    SheetService.insert('Drafts', row);
    ReviewService.invalidateApprovals(req.requestId, 3, 'Draft changed');
    AuditService.activity(prev.length ? 'DRAFT_REVISED' : 'DRAFT_GENERATED', req.requestId, 'ReplyService', stage + ' draft v' + row.version + ' (' + lang + ', ' + source + ')' + (v.ok ? '' : ' — validation errors: ' + v.errors.join(' ')), v.ok ? 'Info' : 'Warning');
    return row;
  }

  function buildText(a, req, stage, lang) {
    var base = stage === 'INITIAL' ? initialText(a, lang) : finalText(a, req.reviewJson || {}, lang);
    var source = 'Template (deterministic demo — not AI)';
    var ai = AIService.getPublicConfig();
    if (ai.enabled && ai.status === 'Connected' && base) {
      try {
        var review = req.reviewJson || {};
        var outcome = stage === 'FINAL' ? { decision: review.decision, executionStatus: review.execution && review.execution.status, outcome: review.execution && review.execution.outcome } : null;
        var r = AIService.callJSON(PromptService.draft(a, stage, lang, base, outcome), 'draft_' + stage.toLowerCase(), req.requestId);
        var execStatus = review.execution && review.execution.status;
        if (r.json && typeof r.json.text === 'string' && validate(r.json.text, stage, execStatus).ok) return { text: r.json.text, source: 'AI (' + r.provider + ' · ' + r.model + ')' };
        AuditService.error('AI_OUTPUT_VALIDATION_FAILED', req.requestId, 'ReplyService', 'AI draft rejected by validator; template used instead.');
        source += ' — AI draft rejected by validator';
      } catch (e) {
        AuditService.error('AI_CALL_FAILED', req.requestId, 'ReplyService', String(e.message || e));
        source += ' — AI unavailable';
      }
    }
    return { text: base, source: source };
  }

  function generate(requestId, stage, language, user) {
    var req = WorkflowService.getRequest(requestId);
    var a = req.analysisJson;
    if (!a) throw new Error('Request has not been processed.');
    if (req.stale) throw new Error('Recommendation is stale (' + req.staleReason + '). Re-evaluate before drafting.');
    var lang = language || a.classification.language || 'en';
    if (stage === 'FINAL') {
      var allowed = ['Pending Final Reply', 'Pending Reply Approval', 'Manual Execution Failed', 'Reply Approved', 'Pending Manual Sending'];
      if (allowed.indexOf(req.status) < 0) throw new Error('Final draft is available after Paula records her decision and the actual outcome (current status: ' + req.status + ').');
    }
    var built = buildText(a, req, stage, lang);
    var row = store(req, stage, lang, built.text, built.source, user);
    if (stage === 'FINAL') {
      if (req.status === 'Reply Approved' || req.status === 'Pending Manual Sending') WorkflowService.setStatus(requestId, 'Pending Reply Approval', 'Final draft regenerated — approval invalidated');
      else if (req.status !== 'Pending Reply Approval') WorkflowService.setStatus(requestId, 'Pending Reply Approval', 'Final draft generated');
    }
    return row;
  }

  function revise(requestId, instruction, language, user) {
    var req = WorkflowService.getRequest(requestId);
    var cur = current(requestId);
    if (!cur) throw new Error('No draft to revise.');
    if (instruction === 'language') return generate(requestId, cur.stage, language, user);
    var allowed = ['concise', 'empathetic', 'professional'];
    if (allowed.indexOf(instruction) < 0) throw new Error('Unknown revision.');
    var text = null, source = 'Template revision (deterministic — not AI)';
    var ai = AIService.getPublicConfig();
    if (ai.enabled && ai.status === 'Connected') {
      try {
        var r = AIService.callJSON(PromptService.revise(cur.text, 'Make it more ' + instruction, cur.language), 'draft_revision', requestId);
        if (r.json && typeof r.json.text === 'string') { text = r.json.text; source = 'AI revision (' + r.provider + ')'; }
      } catch (e) { AuditService.error('AI_CALL_FAILED', requestId, 'ReplyService', String(e.message || e)); }
    }
    if (text === null) text = reviseDeterministic(cur.text, instruction, cur.language);
    var row = store(req, cur.stage, cur.language, text, source, user);
    if (row.stage === 'FINAL' && (req.status === 'Reply Approved' || req.status === 'Pending Manual Sending')) WorkflowService.setStatus(requestId, 'Pending Reply Approval', 'Draft revised — approval invalidated');
    return row;
  }

  function saveEdit(requestId, text, user) {
    var req = WorkflowService.getRequest(requestId);
    var cur = current(requestId);
    if (!cur) throw new Error('No draft to edit.');
    if (cur.text === text) return cur;
    var row = store(req, cur.stage, cur.language, String(text), 'Edited by ' + ((user && user.name) || 'reviewer'), user);
    if (row.stage === 'FINAL' && (req.status === 'Reply Approved' || req.status === 'Pending Manual Sending')) WorkflowService.setStatus(requestId, 'Pending Reply Approval', 'Draft edited — approval invalidated');
    return row;
  }

  return { validate: validate, hasClaim: hasClaim, initialText: initialText, finalText: finalText, generate: generate, revise: revise, saveEdit: saveEdit, current: current, drafts: drafts, invalidateAll: invalidateAll, store: store, buildText: buildText };
})();
