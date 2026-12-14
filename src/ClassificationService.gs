/**
 * ClassificationService.gs — intent classification & detail extraction.
 *
 * Two interchangeable extractors produce the SAME structured schema:
 *  - AI extractor (AIService + PromptService) when an AI provider is configured and enabled;
 *  - Deterministic demo extractor (rules + date resolver below) otherwise.
 * Every output is validated before it can be used. Invalid AI output falls back to the
 * deterministic extractor and is logged — it can never bypass review.
 */
var ClassificationService = (function () {

  var INTENTS = ['new_booking', 'rescheduling', 'cancellation', 'credit_inquiry', 'credit_dispute', 'package_inquiry',
    'package_completion', 'package_renewal', 'immersion_inquiry', 'couple_session_inquiry', 'withdrawn_request',
    'automatic_reply', 'other_unclear'];
  var INTENT_LABELS = {
    new_booking: 'New booking', rescheduling: 'Rescheduling', cancellation: 'Cancellation', credit_inquiry: 'Credit inquiry',
    credit_dispute: 'Credit dispute', package_inquiry: 'Package inquiry', package_completion: 'Package completion',
    package_renewal: 'Package renewal', immersion_inquiry: 'Immersion inquiry', couple_session_inquiry: 'Couple-session inquiry',
    withdrawn_request: 'Withdrawn request', automatic_reply: 'Automatic reply', other_unclear: 'Other / unclear'
  };

  var WEEKDAYS = {
    sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6,
    domingo: 0, lunes: 1, martes: 2, 'miércoles': 3, miercoles: 3, jueves: 4, viernes: 5, 'sábado': 6, sabado: 6
  };

  // ------------------------------------------------------------------ helpers
  function lower(s) { return String(s || '').toLowerCase(); }

  function detectLanguage(text) {
    var words = lower(text).replace(/[^a-záéíóúñü\s']/g, ' ').split(/\s+/);
    var ES = ['hola', 'podemos', 'cambiar', 'mi', 'clase', 'del', 'las', 'otro', 'día', 'próxima', 'semana', 'muchas', 'gracias', 'por', 'favor', 'que', 'el', 'para', 'puedo', 'quiero', 'mañana', 'clases', 'con', 'es', 'una'];
    var EN = ['the', 'my', 'to', 'i', 'you', 'class', 'please', 'can', 'and', 'is', 'at', 'of', 'for', 'we', 'it', 'me', 'thanks', 'thank', 'have', 'would', 'what'];
    var es = 0, en = 0;
    words.forEach(function (w) { if (ES.indexOf(w) >= 0) es++; if (EN.indexOf(w) >= 0) en++; });
    if (es > en) return { language: 'es', mixed: en >= 2 };
    return { language: 'en', mixed: es >= 2 };
  }

  function to24(h, ap) {
    ap = lower(ap).replace(/\./g, '');
    if (ap === 'pm' && h < 12) return h + 12;
    if (ap === 'am' && h === 12) return 0;
    return h;
  }

  function weekOfMonday(key) {
    var dow = U.dowOfKey(key);
    var back = (dow + 6) % 7;
    return U.addDays(key, -back);
  }

  // ------------------------------------------------------------------ date mentions
  function findMentions(text) {
    var ms = [];
    var re = /\b(today|hoy|tomorrow)('s)?\b|\b(?:(last|next|this|el|del|pr[oó]ximo)\s+)?(monday|tuesday|wednesday|thursday|friday|saturday|sunday|lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo)('s)?\b|\b(?:december|dec|diciembre)\s+(\d{1,2})\b|\b(\d{1,2})\s+de\s+diciembre\b|\bthe\s+(\d{1,2})(?:st|nd|rd|th)\b/gi;
    var m;
    while ((m = re.exec(text)) !== null) {
      var mention = { start: m.index, end: m.index + m[0].length, text: m[0] };
      if (m[1]) mention.kind = lower(m[1]) === 'tomorrow' ? 'tomorrow' : 'today';
      else if (m[4]) { mention.kind = 'weekday'; mention.dow = WEEKDAYS[lower(m[4])]; mention.prefix = lower(m[3] || ''); }
      else if (m[6] || m[7]) { mention.kind = 'monthday'; mention.day = +(m[6] || m[7]); }
      else if (m[8]) { mention.kind = 'ordinal'; mention.day = +m[8]; }
      ms.push(mention);
    }
    return ms;
  }

  function resolveMention(mn, receivedKey, ambiguities) {
    var rp = U.keyToParts(receivedKey);
    if (mn.kind === 'today') return receivedKey;
    if (mn.kind === 'tomorrow') return U.addDays(receivedKey, 1);
    if (mn.kind === 'monthday') return rp.y + '-12-' + U.pad(mn.day);
    if (mn.kind === 'ordinal') {
      var key = rp.y + '-' + U.pad(rp.m) + '-' + U.pad(mn.day);
      if (mn.day < rp.d) {
        var nm = rp.m === 12 ? 1 : rp.m + 1, ny = rp.m === 12 ? rp.y + 1 : rp.y;
        key = ny + '-' + U.pad(nm) + '-' + U.pad(mn.day);
      }
      return key;
    }
    if (mn.kind === 'weekday') {
      var i, k;
      if (mn.prefix === 'last') {
        for (i = 1; i <= 7; i++) { k = U.addDays(receivedKey, -i); if (U.dowOfKey(k) === mn.dow) break; }
        if (i <= 2) ambiguities.push('"' + mn.text + '" resolved to ' + U.fmtKey(k) + '; it could also mean ' + U.fmtKey(U.addDays(k, -7)) + '.');
        return k;
      }
      for (i = 1; i <= 7; i++) { k = U.addDays(receivedKey, i); if (U.dowOfKey(k) === mn.dow) break; }
      if (mn.prefix === 'next' && weekOfMonday(k) === weekOfMonday(receivedKey)) {
        ambiguities.push('"' + mn.text + '" could mean ' + U.fmtKey(k) + ' or ' + U.fmtKey(U.addDays(k, 7)) + '; interpreted as the following week.');
        k = U.addDays(k, 7);
      }
      return k;
    }
    return null;
  }

  function timeAfter(text, from, to) {
    var seg = text.slice(from, Math.min(to, from + 32));
    var m = seg.match(/^[^.?!]{0,22}?\b(?:at|a las|@)\s*(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?/i);
    if (!m) return null;
    return { h: +m[1], mi: +(m[2] || 0), ap: m[3] || '' };
  }

  function extractDates(text, receivedIso) {
    var rk = U.etParts(receivedIso).key;
    var ambiguities = [];
    var out = { existing: null, requested: null, historical: null, range: null, window: null, ambiguities: ambiguities, assumptions: [] };

    // explicit range "December 14 to 27"
    var rr = text.match(/\b(?:december|dec|diciembre)\s+(\d{1,2})\s*(?:to|-|–|through|until|al|hasta)\s*(?:(?:december|dec|diciembre)\s+)?(\d{1,2})\b/i);
    var rel = /\bnext\s+two\s+weeks\b|\bpr[oó]ximas\s+dos\s+semanas\b/i.test(text);
    var y = U.keyToParts(rk).y;
    if (rr) {
      out.range = { start: y + '-12-' + U.pad(+rr[1]), end: y + '-12-' + U.pad(+rr[2]), text: rr[0] };
      if (rel) ambiguities.push('Both "next two weeks" (through ' + U.fmtKey(U.addDays(rk, 14)) + ') and an explicit travel range (' + rr[0] + ') were given; the explicit range was used.');
    } else if (rel) {
      out.range = { start: U.addDays(rk, 1), end: U.addDays(rk, 14), text: 'next two weeks' };
    }

    // requested window "another day next week"
    if (/(another|other|different)\s+day|otro\s+d[ií]a/i.test(text)) {
      if (/next\s+week|pr[oó]xima\s+semana|semana\s+que\s+viene/i.test(text)) {
        var mon = U.addDays(weekOfMonday(rk), 7);
        out.window = { start: mon, end: U.addDays(mon, 6), label: 'Next week (' + U.fmtKey(mon) + ' – ' + U.fmtKey(U.addDays(mon, 6)) + ')' };
      } else {
        out.window = { start: U.addDays(rk, 1), end: U.addDays(rk, 14), label: 'Another day (next two weeks)' };
      }
    }

    var mentions = findMentions(text).filter(function (mn) {
      return !(out.range && rr && mn.start >= text.indexOf(rr[0]) && mn.start < text.indexOf(rr[0]) + rr[0].length);
    });
    // drop mentions the writer corrected ("Tomorrow's... sorry, Friday's")
    for (var i = 0; i < mentions.length - 1; i++) {
      var between = text.slice(mentions[i].end, mentions[i + 1].start);
      if (/sorry|i mean|perd[oó]n|quiero decir/i.test(between)) {
        ambiguities.push('Writer corrected "' + mentions[i].text + '" to "' + mentions[i + 1].text + '".');
        mentions[i].corrected = true;
      }
    }
    mentions = mentions.filter(function (m) { return !m.corrected; });

    mentions.forEach(function (mn, idx) {
      var nextStart = idx + 1 < mentions.length ? mentions[idx + 1].start : text.length;
      var before = text.slice(Math.max(0, mn.start - 14), mn.start);
      var after = text.slice(mn.end, Math.min(text.length, mn.end + 30));
      var t = timeAfter(text, mn.end, nextStart);
      var role = 'existing';
      if (mn.prefix === 'last') role = 'historical';
      else if (/\b(to|do|into)\s+$/i.test(before) || /^[^.?!]{0,25}\binstead\b/i.test(after)) role = 'requested';
      var key = resolveMention(mn, rk, ambiguities);
      var item = { date: key, text: mn.text + (t ? ' at ' + t.h + (t.mi ? ':' + U.pad(t.mi) : '') + (t.ap ? ' ' + t.ap : '') : ''), kind: mn.kind, time: null, hourHint: null };
      if (t) {
        if (t.ap) item.time = U.pad(to24(t.h, t.ap)) + ':' + U.pad(t.mi);
        else item.hourHint = t.h % 12;
        item.rawTime = t;
      }
      if (role === 'historical' && !out.historical) out.historical = item;
      else if (role === 'requested' && !out.requested) out.requested = item;
      else if (role === 'existing' && !out.existing) out.existing = item;
    });

    // requested date relative to the affected session ("move Monday to Thursday")
    if (out.requested && out.existing && out.requested.kind === 'weekday' && out.requested.date <= out.existing.date) {
      var orig = out.requested.date;
      while (out.requested.date <= out.existing.date) out.requested.date = U.addDays(out.requested.date, 7);
      ambiguities.push('"' + out.requested.text + '" interpreted as ' + U.fmtKey(out.requested.date) + ' (after the affected session); it could also mean ' + U.fmtKey(orig) + '.');
    }
    // requested time without am/pm → business-hours assumption
    if (out.requested && out.requested.rawTime && !out.requested.time) {
      var h = out.requested.rawTime.h;
      var h24 = (h >= 7 && h <= 11) ? h : (h === 12 ? 12 : h + 12);
      out.requested.time = U.pad(h24) + ':' + U.pad(out.requested.rawTime.mi);
      out.assumptions.push('Requested time "' + h + '" has no AM/PM; assumed ' + U.fmtTime(h24, out.requested.rawTime.mi) + ' (business hours).');
    }
    return out;
  }

  // ------------------------------------------------------------------ deterministic extractor
  function deterministic(email) {
    var body = String(email.body || '');
    var text = body.replace(/\s+/g, ' ');
    var t = lower(text);
    var lang = detectLanguage(text);
    var res = {
      primaryIntent: 'other_unclear', additionalIntents: [], language: lang.language, languageMixed: lang.mixed,
      existingSessionRef: null, requestedDate: null, requestedTime: null, requestedWindow: null, historicalRef: null,
      reason: '', context: '', missingInformation: [], withdrawn: false, automaticReply: false,
      humanDecisionRequired: true, emergencySignals: [], ambiguities: [], assumptions: [], bulk: false,
      source: 'Deterministic demo extractor (rules — not AI)'
    };

    if (/^\s*(automatic reply|auto-?reply|out of (the )?office|respuesta autom[aá]tica)\b/i.test(text) || /\bI'?m out of the office\b/i.test(text)) {
      res.primaryIntent = 'automatic_reply';
      res.automaticReply = true;
      res.humanDecisionRequired = false;
      var until = text.match(/until\s+(?:december|dec)\s+(\d{1,2})/i);
      res.context = 'Automatic out-of-office reply' + (until ? ' (sender away until Dec ' + until[1] + ')' : '') + '. Contains no scheduling request.';
      return res;
    }

    var d = extractDates(text, email.receivedAt);
    res.ambiguities = d.ambiguities;
    res.assumptions = d.assumptions;
    if (d.existing) res.existingSessionRef = { date: d.existing.date, time: d.existing.time, hourHint: d.existing.hourHint, text: d.existing.text };
    if (d.range) res.existingSessionRef = { rangeStart: d.range.start, rangeEnd: d.range.end, text: d.range.text };
    if (d.requested) { res.requestedDate = d.requested.date; res.requestedTime = d.requested.time; }
    if (d.window) res.requestedWindow = d.window;
    if (d.historical) res.historicalRef = { date: d.historical.date, text: d.historical.text };

    // intents
    var has = {};
    if (/\b(never ?mind|disregard|ignore my (last|previous)|i'?ll be in class|olv[ií]da(lo|te)|ya no es necesario)\b/i.test(text)) has.withdrawn_request = 1;
    if (/\bcancel|cancelar/i.test(text)) has.cancellation = 1;
    if (/\breschedul|\bmove (my|the|our)\b|\bcambiar\b|\binstead\b|(another|other|different) day|otro d[ií]a/i.test(text)) has.rescheduling = 1;
    if (/credit(ed)? (it |that )?back|refund|reembols|didn'?t work|did not work|no funcion[oó]/i.test(text)) has.credit_dispute = 1;
    if (/how many (classes|credits)|(classes|credits) (i have )?left|cu[aá]ntas clases|use (one of )?(our|my) credits?|uses? a credit/i.test(text)) has.credit_inquiry = 1;
    if (/immersion|inmersi[oó]n/i.test(text)) has.immersion_inquiry = 1;
    if (/last one|last class|final class|[uú]ltima clase/i.test(text)) has.package_completion = 1;
    if (/renew|another package|more classes|renovar/i.test(text)) has.package_renewal = 1;
    if (!has.immersion_inquiry && /how much|price|pricing|cost|package|paquete|cu[aá]nto cuesta/i.test(text)) has.package_inquiry = 1;
    if (/on my own|by myself|\balone\b|without (him|her)|\bsola\b|\bsin (él|ella)\b/i.test(text)) has.couple_session_inquiry = 1;
    if (!has.rescheduling && /\bbook (a|another|my)\b|schedule a (new )?class|sign me up|reservar/i.test(text)) has.new_booking = 1;

    var order = ['withdrawn_request', 'rescheduling', 'cancellation', 'couple_session_inquiry', 'credit_dispute', 'new_booking',
      'immersion_inquiry', 'package_completion', 'package_renewal', 'package_inquiry', 'credit_inquiry'];
    var found = order.filter(function (k) { return has[k]; });
    if (has.rescheduling && has.cancellation && (d.requested || d.window)) {
      res.ambiguities.push('Message asks to cancel and rebook another time; treated as a rescheduling request.');
    }
    if (found.length) {
      res.primaryIntent = found[0];
      res.additionalIntents = found.slice(1);
    }
    if (res.primaryIntent === 'withdrawn_request') {
      res.withdrawn = true;
      res.additionalIntents = [];
    }
    res.bulk = /\ball (of )?(my|our) classes\b|todas (mis|nuestras) clases/i.test(text) || !!(res.existingSessionRef && res.existingSessionRef.rangeStart);

    // reason / context (verbatim fragments from the email)
    var clauses = body.split(/(?<=[.!?])\s+|,\s+/);
    var reasonClause = clauses.filter(function (c) {
      return /because|since|sick|ill\b|emergency|hospital|travel|can'?t make|cannot make|didn'?t work|porque|enferm|viaj/i.test(c);
    });
    res.reason = reasonClause.join(' ').trim();
    var em = text.match(/\b(sick|ill|emergency|hospital|accident|funeral|urgent|enferm[oa]|emergencia)\b/gi);
    res.emergencySignals = em ? em.map(lower) : [];
    var ctxBits = [];
    if (/^\s*also\b/i.test(text)) ctxBits.push('Message begins with "Also" — may continue an earlier conversation; no thread metadata is available in the sample.');
    if (lang.mixed) ctxBits.push('Mixed English/Spanish message.');
    if (has.immersion_inquiry) ctxBits.push('Asks about an immersion programme (details/pricing). No immersion pricing exists in approved data.');
    res.context = ctxBits.join(' ');

    // missing information
    var I = res.primaryIntent;
    if (I === 'rescheduling') {
      if (!res.existingSessionRef) res.missingInformation.push('Which class to move (date/time)');
      if (!res.requestedDate && !res.requestedWindow) res.missingInformation.push('Preferred new date and time');
      if (res.requestedDate && !res.requestedTime) res.missingInformation.push('Preferred new time');
    }
    if (I === 'cancellation' && !res.existingSessionRef) res.missingInformation.push('Which class(es) to cancel');
    if (I === 'credit_dispute') res.missingInformation.push('Exact date of the affected class (historical records)');
    if (I === 'other_unclear') res.missingInformation.push('What the sender is asking for');
    return res;
  }

  // ------------------------------------------------------------------ validation (applies to AI and rules output)
  function validate(o) {
    var errs = [];
    if (!o || typeof o !== 'object') return ['Output is not an object'];
    if (INTENTS.indexOf(o.primaryIntent) < 0) errs.push('primaryIntent not in allowed set: ' + o.primaryIntent);
    if (!Array.isArray(o.additionalIntents)) errs.push('additionalIntents must be an array');
    else o.additionalIntents.forEach(function (x) { if (INTENTS.indexOf(x) < 0) errs.push('additional intent not allowed: ' + x); });
    if (['en', 'es'].indexOf(o.language) < 0) errs.push('language must be en or es');
    var dateRe = /^\d{4}-\d{2}-\d{2}$/, timeRe = /^([01]\d|2[0-3]):[0-5]\d$/;
    if (o.requestedDate != null && !dateRe.test(o.requestedDate)) errs.push('requestedDate must be YYYY-MM-DD or null');
    if (o.requestedTime != null && !timeRe.test(o.requestedTime)) errs.push('requestedTime must be HH:MM or null');
    var r = o.existingSessionRef;
    if (r != null) {
      if (typeof r !== 'object') errs.push('existingSessionRef must be an object or null');
      else {
        if (r.date != null && !dateRe.test(r.date)) errs.push('existingSessionRef.date invalid');
        if (r.time != null && !timeRe.test(r.time)) errs.push('existingSessionRef.time invalid');
        if (r.rangeStart != null && !dateRe.test(r.rangeStart)) errs.push('existingSessionRef.rangeStart invalid');
        if (r.rangeEnd != null && !dateRe.test(r.rangeEnd)) errs.push('existingSessionRef.rangeEnd invalid');
      }
    }
    ['withdrawn', 'automaticReply', 'humanDecisionRequired'].forEach(function (k) { if (typeof o[k] !== 'boolean') errs.push(k + ' must be boolean'); });
    if (!Array.isArray(o.missingInformation)) errs.push('missingInformation must be an array');
    if (o.automaticReply && o.primaryIntent !== 'automatic_reply') errs.push('automaticReply=true but primaryIntent is not automatic_reply');
    if (o.withdrawn && o.primaryIntent !== 'withdrawn_request') errs.push('withdrawn=true but primaryIntent is not withdrawn_request');
    return errs;
  }

  /** Classify with AI if enabled; otherwise (or on invalid output) use deterministic rules. */
  function classify(email, requestId) {
    var ai = AIService.getPublicConfig();
    if (ai.enabled && ai.status === 'Connected') {
      try {
        var resp = AIService.callJSON(PromptService.classification(email), 'classification', requestId);
        var o = normalizeAI(resp.json);
        var errs = validate(o);
        if (!errs.length) {
          o.source = 'AI (' + resp.provider + ' · ' + resp.model + ')';
          o.ambiguities = o.ambiguities || [];
          o.assumptions = o.assumptions || [];
          o.emergencySignals = o.emergencySignals || [];
          AuditService.activity('EMAIL_CLASSIFIED', requestId, 'ClassificationService', 'AI classification: ' + o.primaryIntent);
          return o;
        }
        AuditService.error('AI_OUTPUT_VALIDATION_FAILED', requestId, 'ClassificationService', 'AI classification rejected: ' + errs.join('; '));
        var fb = deterministic(email);
        fb.source += ' — fallback after invalid AI output';
        fb.aiValidationErrors = errs;
        return fb;
      } catch (e) {
        AuditService.error('AI_CALL_FAILED', requestId, 'ClassificationService', String(e.message || e));
        var fb2 = deterministic(email);
        fb2.source += ' — fallback after AI call failure';
        return fb2;
      }
    }
    var r = deterministic(email);
    var errs2 = validate(r);
    if (errs2.length) throw new Error('Deterministic classifier produced invalid output: ' + errs2.join('; '));
    AuditService.activity('EMAIL_CLASSIFIED', requestId, 'ClassificationService', 'Rules classification: ' + r.primaryIntent);
    return r;
  }

  function normalizeAI(j) {
    if (!j || typeof j !== 'object') return j;
    j.additionalIntents = j.additionalIntents || [];
    j.missingInformation = j.missingInformation || [];
    ['existingSessionRef', 'requestedDate', 'requestedTime', 'requestedWindow', 'historicalRef'].forEach(function (k) { if (j[k] === '' || j[k] === undefined) j[k] = null; });
    return j;
  }

  return { INTENTS: INTENTS, INTENT_LABELS: INTENT_LABELS, classify: classify, deterministic: deterministic, validate: validate, detectLanguage: detectLanguage };
})();
