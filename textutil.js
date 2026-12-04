/* Text helpers used for live feedback in the browser. The server recomputes everything from the typed
   text with supabase/functions/app-api/logic.ts; tests/textutil.parity.test.mjs keeps both in sync. */
(function (root) {
  function normalize(input) {
    return String(input == null ? "" : input).normalize("NFC")
      .replace(/[​-‏‪-‮⁦-⁩﻿]/g, "")
      .replace(/[ً-ٰٟ]/g, "")
      .replace(/ـ/g, "")
      .replace(/[آأإٱ]/g, "ا")
      .replace(/[ىی]/g, "ي")
      .replace(/ة/g, "ه")
      .replace(/[٠-٩]/g, function (ch) { return String(ch.charCodeAt(0) - 0x0660); })
      .replace(/[۰-۹]/g, function (ch) { return String(ch.charCodeAt(0) - 0x06F0); })
      .replace(/\s+/g, " ").trim();
  }

  function levenshtein(left, right) {
    var a = Array.from(left), b = Array.from(right);
    if (!a.length) return b.length;
    if (!b.length) return a.length;
    var previous = Array.from({ length: b.length + 1 }, function (_, index) { return index; });
    for (var i = 1; i <= a.length; i++) {
      var current = [i];
      for (var j = 1; j <= b.length; j++) {
        var cost = a[i - 1] === b[j - 1] ? 0 : 1;
        current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
      }
      previous = current;
    }
    return previous[b.length];
  }

  function scoreTurn(target, typed) {
    var a = normalize(target), b = normalize(typed);
    var targetLength = Array.from(a).length, typedLength = Array.from(b).length;
    if (!typedLength) return { accuracy: 0, distance: targetLength, chars: 0 };
    var distance = levenshtein(a, b);
    var longest = Math.max(targetLength, typedLength, 1);
    return { accuracy: Math.max(0, Number(((1 - distance / longest) * 100).toFixed(1))), distance: distance, chars: typedLength };
  }

  function cairoDate(ms) {
    return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit" })
      .format(new Date(ms == null ? Date.now() : ms));
  }

  /* Same rules as escapeHtmlAttr / safeResetCodeFromQuery in supabase/functions/app-api/auth.ts (parity-tested). */
  function escapeAttr(value) {
    return String(value == null ? "" : value).replace(/[&<>"'`=\/]/g, function (ch) { return "&#" + ch.charCodeAt(0) + ";"; });
  }

  function safeResetCode(search) {
    var raw = new URLSearchParams(search).get("reset") || "";
    return /^[A-Za-z0-9]{6,32}$/.test(raw) ? raw : "";
  }

  var api = { normalize: normalize, levenshtein: levenshtein, scoreTurn: scoreTurn, cairoDate: cairoDate,
    escapeAttr: escapeAttr, safeResetCode: safeResetCode };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.TextUtil = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
