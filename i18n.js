/* Minimal UI localisation (English / Arabic) for the trainee-facing screens. Staff screens stay English. */
(function (root) {
  var STRINGS = {
    en: {
      "app.title": "Chat Typing Simulator & Batch Rooms",
      "app.signOut": "Switch User / Sign Out",
      "lang.toggle": "العربية",
      "gate.trainee": "Agent / Trainee Entry",
      "gate.staff": "Trainer / Admin",
      "gate.joinTitle": "Join Batch Room or Continue Training",
      "gate.help": "First time? Enter your Room Code, Full Name, email, phone and 14-digit National ID once. Returning? Just enter your 14-digit National ID.",
      "gate.details": "First-time registration details (returning trainees need only their National ID)",
      "gate.roomCode": "Batch Room Code (auto-filled from invite link)",
      "gate.fullName": "Full Name (required first time only)",
      "gate.workEmail": "Personal / Work Email *",
      "gate.phone": "Phone Number *",
      "gate.talabatEmail": "Talabat Email (optional)",
      "gate.talabatEmailPh": "Leave blank if not created yet",
      "gate.nid": "14-Digit National ID *",
      "gate.nidPh": "Enter 14 digits",
      "gate.nidHelp": "National ID must be exactly 14 digits. It is used only to verify your trainee record.",
      "gate.nidInvalid": "Invalid National ID: enter exactly 14 digits.",
      "gate.start": "Start Typing Session",
      "gate.verifying": "Verifying…",
      "gate.privacy": "Your National ID is used only for registration/sign-in and is never shown in your profile or reports. It is stored only as a salted hash.",
      "sim.tab": "Typing Test",
      "sim.turnProgress": "Turn Progress",
      "sim.liveAcc": "Live Accuracy",
      "sim.errors": "Typing Errors",
      "sim.dailyScore": "Today's Daily Score",
      "sim.scenario": "Active Scenario",
      "sim.duration": "Test duration",
      "sim.min1": "1 minute", "sim.min2": "2 minutes", "sim.min3": "3 minutes", "sim.min5": "5 minutes",
      "sim.start": "Start test",
      "sim.starting": "Starting…",
      "sim.finished": "Test finished",
      "sim.choose": "Choose a scenario, then start.",
      "sim.running": "Test in progress",
      "sim.next": "Next Random Chat",
      "sim.send": "Send Reply (Enter)",
      "sim.turn": "Turn {n} of {total}",
      "sim.placeholderLocked": "Press Start test to begin typing...",
      "sim.discard": "Discard the current timed test and start a different scenario?",
      "sim.noScenarios": "No scenarios available",
      "profile.user": "User #{n}",
      "profile.noEmail": "No email",
      "profile.noPhone": "No phone",
      "profile.talabat": "Talabat email",
      "profile.notCreated": "Not Created Yet",
      "reminder.title": "Talabat email reminder",
      "reminder.text": "Your Talabat email is not created yet. Please add it as soon as it is available.",
      "reminder.ph": "Talabat email",
      "reminder.save": "Save email",
      "reminder.dismiss": "Remind me in 3 days",
      "restricted": "Your account is restricted: you can review your results but cannot start new tests. Contact your trainer.",
      "history.title": "My Chats",
      "history.date": "Date", "history.room": "Room", "history.scenario": "Scenario",
      "history.accuracy": "Accuracy", "history.score": "Score", "history.status": "Status", "history.notes": "Notes",
      "history.empty": "No chats yet.",
      "status.verified": "Verified", "status.flagged": "Flagged for review", "status.expired": "Time expired",
      "status.anomalous": "Not counted", "status.abandoned": "Abandoned", "status.unknown": "Legacy",
      "result.summary": "{turns} of 4 turns | {acc}% accuracy | {errors} character differences",
      "result.verified": "Saved.",
      "result.flagged": "Saved and flagged for trainer review: {reason}",
      "result.expired": "Time expired. Partial result saved ({turns} of 4 turns).",
      "result.anomalous": "Not counted: {reason}",
      "result.abandoned": "Session closed.",
      "result.saving": "Saving…",
      "result.failed": "The chat finished, but the result could not be confirmed: {message}",
      "result.qa": "QA preview. This run was not saved."
    },
    ar: {
      "app.title": "محاكي الكتابة في المحادثات وغرف الدفعات",
      "app.signOut": "تبديل المستخدم / تسجيل الخروج",
      "lang.toggle": "English",
      "gate.trainee": "دخول الموظف / المتدرب",
      "gate.staff": "المدرب / الإدارة",
      "gate.joinTitle": "انضم إلى غرفة الدفعة أو تابع التدريب",
      "gate.help": "أول مرة؟ أدخل كود الغرفة والاسم الكامل والبريد والهاتف والرقم القومي (14 رقمًا) مرة واحدة. عائد؟ أدخل الرقم القومي فقط.",
      "gate.details": "بيانات التسجيل لأول مرة (المتدرب العائد يحتاج الرقم القومي فقط)",
      "gate.roomCode": "كود غرفة الدفعة (يُملأ تلقائيًا من رابط الدعوة)",
      "gate.fullName": "الاسم الكامل (مطلوب أول مرة فقط)",
      "gate.workEmail": "البريد الشخصي / بريد العمل *",
      "gate.phone": "رقم الهاتف *",
      "gate.talabatEmail": "بريد طلبات (اختياري)",
      "gate.talabatEmailPh": "اتركه فارغًا إن لم يتم إنشاؤه بعد",
      "gate.nid": "الرقم القومي (14 رقمًا) *",
      "gate.nidPh": "أدخل 14 رقمًا",
      "gate.nidHelp": "يجب أن يتكون الرقم القومي من 14 رقمًا بالضبط. يُستخدم فقط للتحقق من سجل المتدرب.",
      "gate.nidInvalid": "رقم قومي غير صالح: أدخل 14 رقمًا بالضبط.",
      "gate.start": "ابدأ جلسة الكتابة",
      "gate.verifying": "جارٍ التحقق…",
      "gate.privacy": "يُستخدم رقمك القومي للتسجيل وتسجيل الدخول فقط ولا يظهر في ملفك أو التقارير، ويُخزَّن كقيمة مُشفَّرة فقط.",
      "sim.tab": "اختبار الكتابة",
      "sim.turnProgress": "تقدم الأدوار",
      "sim.liveAcc": "الدقة الحالية",
      "sim.errors": "أخطاء الكتابة",
      "sim.dailyScore": "درجة اليوم",
      "sim.scenario": "السيناريو الحالي",
      "sim.duration": "مدة الاختبار",
      "sim.min1": "دقيقة واحدة", "sim.min2": "دقيقتان", "sim.min3": "3 دقائق", "sim.min5": "5 دقائق",
      "sim.start": "ابدأ الاختبار",
      "sim.starting": "جارٍ البدء…",
      "sim.finished": "انتهى الاختبار",
      "sim.choose": "اختر سيناريو ثم ابدأ.",
      "sim.running": "الاختبار قيد التنفيذ",
      "sim.next": "محادثة عشوائية أخرى",
      "sim.send": "إرسال الرد (Enter)",
      "sim.turn": "الدور {n} من {total}",
      "sim.placeholderLocked": "اضغط «ابدأ الاختبار» لبدء الكتابة...",
      "sim.discard": "هل تريد إلغاء الاختبار الحالي وبدء سيناريو مختلف؟",
      "sim.noScenarios": "لا توجد سيناريوهات متاحة",
      "profile.user": "المستخدم رقم {n}",
      "profile.noEmail": "لا يوجد بريد",
      "profile.noPhone": "لا يوجد هاتف",
      "profile.talabat": "بريد طلبات",
      "profile.notCreated": "لم يتم إنشاؤه بعد",
      "reminder.title": "تذكير ببريد طلبات",
      "reminder.text": "لم يتم إنشاء بريد طلبات الخاص بك بعد. يرجى إضافته بمجرد توفره.",
      "reminder.ph": "بريد طلبات",
      "reminder.save": "حفظ البريد",
      "reminder.dismiss": "ذكّرني بعد 3 أيام",
      "restricted": "حسابك مقيّد: يمكنك مراجعة نتائجك لكن لا يمكنك بدء اختبارات جديدة. تواصل مع مدربك.",
      "history.title": "محادثاتي",
      "history.date": "التاريخ", "history.room": "الغرفة", "history.scenario": "السيناريو",
      "history.accuracy": "الدقة", "history.score": "الدرجة", "history.status": "الحالة", "history.notes": "ملاحظات",
      "history.empty": "لا توجد محادثات بعد.",
      "status.verified": "موثّق", "status.flagged": "مُعلَّم للمراجعة", "status.expired": "انتهى الوقت",
      "status.anomalous": "غير محتسب", "status.abandoned": "متروك", "status.unknown": "قديم",
      "result.summary": "{turns} من 4 أدوار | دقة {acc}% | {errors} اختلاف في الحروف",
      "result.verified": "تم الحفظ.",
      "result.flagged": "تم الحفظ وتعليمه لمراجعة المدرب: {reason}",
      "result.expired": "انتهى الوقت. تم حفظ نتيجة جزئية ({turns} من 4 أدوار).",
      "result.anomalous": "غير محتسب: {reason}",
      "result.abandoned": "تم إغلاق الجلسة.",
      "result.saving": "جارٍ الحفظ…",
      "result.failed": "انتهت المحادثة لكن تعذّر تأكيد النتيجة: {message}",
      "result.qa": "معاينة للجودة. لم يتم حفظ هذه المحاولة."
    }
  };

  var lang = "en";
  try { lang = localStorage.getItem("tlb_lang") || (/^ar/i.test(navigator.language || "") ? "ar" : "en"); } catch (e) { /* storage blocked */ }

  function t(key, vars) {
    var table = STRINGS[lang] || STRINGS.en;
    var value = table[key] != null ? table[key] : (STRINGS.en[key] != null ? STRINGS.en[key] : key);
    return value.replace(/\{(\w+)\}/g, function (_, name) { return vars && vars[name] != null ? vars[name] : ""; });
  }

  function apply() {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === "ar" ? "rtl" : "ltr";
    document.querySelectorAll("[data-i18n]").forEach(function (el) { el.textContent = t(el.getAttribute("data-i18n")); });
    document.querySelectorAll("[data-i18n-placeholder]").forEach(function (el) { el.placeholder = t(el.getAttribute("data-i18n-placeholder")); });
    document.querySelectorAll("[data-i18n-aria]").forEach(function (el) { el.setAttribute("aria-label", t(el.getAttribute("data-i18n-aria"))); });
  }

  function setLang(next) {
    lang = next === "ar" ? "ar" : "en";
    try { localStorage.setItem("tlb_lang", lang); } catch (e) { /* ignore */ }
    apply();
  }

  root.I18N = { t: t, apply: apply, setLang: setLang, get lang() { return lang; } };
})(typeof globalThis !== "undefined" ? globalThis : this);
