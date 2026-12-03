window.BUILTIN_SCENARIOS = [
  // ================= CUSTOMER CARE =================
  {
    id: 'CC_01', dept: 'Customer Care', channel: 'customer_app', lang: 'AR', driver: 'Missing item', partner: 'BBQ',
    greeting: 'أهلا دكتور عون. شكراً لتواصلك مع طلبات. كيف أقدر أساعدك؟',
    turns: [
      { incoming: 'لو سمحت انا طلبت بيبسي مع الاوردر وصلني سفن اب', target: 'مساء الخير يا فندم، أنا آسف جداً لحضرتك وأكيد مش مقبول وصول الطلب بشكل خاطئ، حالاً هراجع الأمر معاك.' },
      { incoming: 'و رنيت ع الديلفري قالي مش مشكلتي', target: 'بعتذر لحضرتك مرة تانية على أسلوب السائق، أستأذنك الانتظار معايا من 2 إلى 4 دقائق لمتابعة حل المشكلة سريعاً؟' },
      { incoming: 'ولا يهمك في انتظارك', target: 'شكراً جداً لصبرك وانتظارك يا فندم، تم رد مبلغ المنتج لمحفظة طلبات فوراً وتقدر تستخدمه في أي طلب قادم.' },
      { incoming: 'تمام شكراً ليك', target: 'تشرفت بمساعدتك اليوم، هيظهر لحضرتك إشعار لتقييم محادثتنا والخدمة المقدمة من خلالي، هل أقدر أساعدك في أي استفسار آخر؟' }
    ]
  },
  {
    id: 'CC_02', dept: 'Customer Care', channel: 'customer_app', lang: 'AR', driver: 'Food quality', partner: 'Al Rifaie, Zahraa El Maadi',
    greeting: 'أهلا أستاذة سما. شكراً لتواصلك مع طلبات. كيف أقدر أساعدك؟',
    turns: [
      { incoming: 'الفراخ وصلت مش مستوية خالص وجودتها سيئة جداً', target: 'أنا بعتذر لحضرتك جداً إن الأكل وصل بالجودة دي، أكيد مش ده المستوى اللي تحبي تستلميه وحالاً هساعدك بأفضل حل.' },
      { incoming: 'يا ريت تشوفولي حل بسرعة', target: 'أستأذن حضرتك من دقيقتين لـ 4 دقائق أراجع تفاصيل الطلب مع القسم المختص، من فضلك لا تغلقي المحادثة.' },
      { incoming: 'تمام معاك', target: 'شكراً لانتظارك يا فندم، قمت حالاً بإعادة قيمة الصنف المتضرر إلى محفظة طلبات الخاصة بك لاستخدامها في طلباتك القادمة.' },
      { incoming: 'شكراً جداً ليكم', target: 'العفو يا فندم، يسعدني تقييمك لمحادثتنا بعد انتهاء الشات لأن رأيك يهمنا جداً، هل تحبي أساعدك في أي شيء آخر؟' }
    ]
  },
  {
    id: 'CC_03', dept: 'Customer Care', channel: 'customer_app', lang: 'AR', driver: 'Late order - Cancel request', partner: 'Koshary Hend, Tagammoa 5',
    greeting: 'أهلا أستاذ كريم. شكراً لتواصلك مع طلبات. كيف أقدر أساعدك؟',
    turns: [
      { incoming: 'الاوردر اتأخر اوي وانا نازل شغلي خلاص مش عايز استلم الغوه', target: 'بعتذر لحضرتك جداً عن التأخير اللي حصل وأتفهم تماماً ضيق وقتك وعدم قدرتك على الانتظار أكتر من كده.' },
      { incoming: 'يا ريت تلغيه وترجعولي الفلوس على الفيزا', target: 'حاضر يا فندم، أستأذنك من 2 إلى 4 دقائق أتحقق من حالة الطلب وأنفذ إلغاء الأوردر واسترداد المبلغ لحضرتك.' },
      { incoming: 'تمام بسرعة لو سمحت', target: 'شكراً لانتظارك يا فندم، تم إلغاء الطلب بنجاح وإرجاع المبلغ بالكامل على بطاقتك البنكية خلال 5 إلى 7 أيام عمل.' },
      { incoming: 'تمام متشكر', target: 'بعتذرلك مرة تانية عن التجربة دي، هيظهر لحضرتك تقييم لمحادثتنا بعد قليل، هل أقدر أساعدك في أي حاجة تانية؟' }
    ]
  },
  {
    id: 'CC_04', dept: 'Customer Care', channel: 'customer_app', lang: 'EN', driver: 'Missing item', partner: 'El Dahan, Tagammoa 5',
    greeting: 'Hi Aleiyeldin. Thanks for contacting talabat. How can I help you today?',
    turns: [
      { incoming: 'My order just arrived and it is missing the soup.', target: 'Hello! I sincerely apologize that your order arrived incomplete; I will check this and sort it out for you right away.' },
      { incoming: 'Refund is easier please, I am leaving this location soon.', target: 'Understood. Please allow me 2 to 4 minutes to process the refund for the missing item, and kindly keep the chat open.' },
      { incoming: 'Sure, take your time.', target: 'Thank you for waiting! I have refunded the missing item amount directly to your talabat wallet for immediate use.' },
      { incoming: 'Great, thank you so much.', target: 'You are most welcome! A quick rating prompt for my assistance today will appear shortly. Is there anything else I can help you with?' }
    ]
  },
  {
    id: 'CC_05', dept: 'Customer Care', channel: 'customer_app', lang: 'EN', driver: 'Check order status', partner: 'Dukes, Dokki',
    greeting: 'Hi Nadine. Thanks for contacting talabat. How can I help you today?',
    turns: [
      { incoming: 'Hi, my order has been stuck on preparing for 40 minutes, is everything okay?', target: 'Hello! I apologize for the wait and understand your concern. Let me check the live status of your order right away.' },
      { incoming: 'Yes please check if a rider is assigned.', target: 'Certainly! Please stay with me for 2 to 4 minutes while I check the rider assignment and contact the branch for you.' },
      { incoming: 'Okay waiting.', target: 'Thank you for holding! Your rider has already picked up the order from the restaurant and will arrive within 12 minutes.' },
      { incoming: 'Awesome, thanks for checking!', target: 'My pleasure! You will see a short rating prompt once our chat closes. Is there anything else I can assist you with today?' }
    ]
  },
  {
    id: 'CC_06', dept: 'Customer Care', channel: 'customer_app', lang: 'EN', driver: 'Order marked delivered but not received', partner: 'Customer App',
    greeting: 'Hello! Thank you for contacting talabat Customer Care. How may I help you today?',
    turns: [
      { incoming: 'My order is marked as delivered, but I have not received it.', target: 'I am sorry to hear that your order has not reached you. I will check the delivery details and help you right away.' },
      { incoming: 'I checked outside and there is nothing here.', target: 'Thank you for checking. Please allow me a few minutes to contact the rider and confirm the exact drop-off location.' },
      { incoming: 'Okay, I will wait.', target: 'Thank you for your patience. I have confirmed the rider delivered it to the neighboring entrance, and I am arranging immediate assistance to get it to you.' },
      { incoming: 'I found it, thank you for sorting this out.', target: 'You are welcome, and I am glad you received your order. You may rate this conversation after we close. Is there anything else I can help you with?' }
    ]
  },

  // ================= UNIVERSAL DEPARTMENT =================
  {
    id: 'UNI_01', dept: 'Universal', channel: 'rider', lang: 'AR', driver: 'Large order - Extra rider support', partner: 'TANTA CAR Fleet',
    greeting: 'مرحبا كابتن عبدالرحمن! معاك دعم مناديب طلبات لمساعدتك 😊',
    turns: [
      { incoming: 'لو سمحت يا فندم الاوردر كبير على الشنطة وفيه مياه كتير عاوز شريك معايا', target: 'مساء الخير يا كابتن نورتني، حالاً هراجع بيانات الطلب لمساعدتك بشكل أفضل.' },
      { incoming: 'اتفضل يا غالي في انتظارك', target: 'يزيد فضلك يا بطل، فعلاً الطلب كبير على حضرتك وحالاً بضيف لك شريك يسند معاك في التوصيل.' },
      { incoming: 'تمام شكراً تعبتك معايا', target: 'انا كدا ضيفت الدعم اللي حضرتك طلبته، وأول ما زميلك يقبل هيظهرلك بياناته على البرنامج عندك بسهولة.' },
      { incoming: 'تسلم ايدك يا غالي', target: 'اتشرفت بتواصلك معانا وربنا يرزقك ويقويك، هيظهرلك إشعار لتقييم المحادثة بعد الإغلاق، محتاج مساعدة في حاجة تانية؟' }
    ]
  },
  {
    id: 'UNI_02', dept: 'Universal', channel: 'rider', lang: 'AR', driver: 'Manual drop-off - Network error', partner: 'TEAM MH Fleet',
    greeting: 'مرحبا كابتن هشام! معاك دعم مناديب طلبات لمساعدتك 😊',
    turns: [
      { incoming: 'السلام عليكم بعد إذنك سلملي الطلب عشان فيه مشكلة في زر التوصيل بيظهر ايرور', target: 'وعليكم السلام يا كابتن تحت أمرك، ممكن توضحلي سبب المشكلة: 1- شبكة 2- إنترنت 3- ممنوع دخول الموقع 4- GPS؟' },
      { incoming: '2 مشكلة انترنت ومش راضي يقفل معايا', target: 'بس كده عينيا ليك، أستأذنك لحظات أراجع تسليم الطلب مع العميل وأقفله لحضرتك حالاً عشان وقتك ومتتعطلش.' },
      { incoming: 'تمام شكراً لحضرتك', target: 'تم تسليم الطلب لحضرتك بنجاح، ويا ريت في المرة الجاية تحاول تعمل تسليم قبل ما تتحرك من الموقع.' },
      { incoming: 'حاضر الف شكر', target: 'أحلى تسليم لأجدع مندوب في طلبات، هيظهرلك تقييم المحادثة بعد قليل، هل أقدر أساعدك في أي استفسار تاني؟' }
    ]
  },
  {
    id: 'UNI_03', dept: 'Universal', channel: 'rider', lang: 'AR', driver: 'Vehicle breakdown - Reassign & Break', partner: 'SPEEDO Fleet',
    greeting: 'مرحبا كابتن مصطفى! معاك دعم مناديب طلبات لمساعدتك 😊',
    turns: [
      { incoming: 'برجاء تحويل الطلب وإضافة بريك عشان العجلة اتخربت مني في الطريق', target: 'ألف سلامة عليك يا كابتن، ممكن بس نأكد نوع العطل عشان نضيف لحضرتك البريك المناسب (ثقب في الإطار أم عطل ماكينة)؟' },
      { incoming: 'أيوه ثقب في الإطار ومش هعرف أكمل', target: 'ولا يهمك خلي بالك من نفسك ومن طريقك أهم حاجة، حالاً هحول الطلب من على حضرتك وأضيفلك بريك لآخر الشيفت.' },
      { incoming: 'تمام تسلم يا غالي', target: 'تم تحويل الطلب بنجاح وإضافة بريك لآخر الشيفت عشان تقدر تصلح العطل براحتك بدون أي تأثير عليك.' },
      { incoming: 'متشكر جداً لذوقك', target: 'ليا الشرف إني ساعدت حضرتك النهاردة وربنا يحفظك في طريقك، محتاج مني أي مساعدة تانية يا أستاذي؟' }
    ]
  },
  {
    id: 'UNI_04', dept: 'Universal', channel: 'vendor_portal', lang: 'AR', driver: 'Vendor - Prepared order & Rider ETA', partner: 'Bazooka Call Center',
    greeting: 'مرحبًا Bazooka Call Center. شكرا لتواصلك مع دعم شركاء طلبات.',
    turns: [
      { incoming: 'مساء الخير الطلب رقم 4758015661 جاهز في الفرع والمندوب متأخر مستلمش', target: 'أهلاً وسهلاً بحضرتك يا فندم، اسمحلي نأكد الطلب: فرع Bazooka المهندسين باسم العميل دعاء عفيفي مظبوط؟' },
      { incoming: 'أيوه مظبوط يا ريت تستعجل المندوب عشان جودة الأكل', target: 'أنا مقدّر قلق حضرتك طبعاً على جودة الأكل، أستأذنك لحظات أتابع موقع المندوب الحالي وأستعجله لحضرتك فوراً.' },
      { incoming: 'تمام في انتظارك', target: 'شكراً لانتظارك يا فندم، المندوب قبل الطلب من 3 دقائق وهو في شارع البستان وهيوصل للاستلام في أقل من 3 دقائق.' },
      { incoming: 'ممتاز شكراً لحضرتك', target: 'اتشرفت بتواصلك معانا ويارب نكون دايماً عند حسن ظنك، شكراً لتواصلك مع دعم شركاء طلبات، هل يوجد أي استفسار آخر؟' }
    ]
  },
  {
    id: 'UNI_05', dept: 'Universal', channel: 'godroid', lang: 'AR', driver: 'GoDroid - Rider follow-up', partner: 'Etoile Patisserie - TGO',
    greeting: 'مرحبًا شريكنا العزيز. شكرا لتواصلك مع دعم شركاء طلبات.',
    turns: [
      { incoming: 'الطلب جاهز عندنا في الفرع ممكن مندوب بسرعة لو سمحت', target: 'أهلاً بيك يا فندم أتمنى تكون بخير، اسمحلي نأكد الطلب: اسم العميل أحمد عطا من فرع Etoile المعادي مظبوط؟' },
      { incoming: 'Ok مظبوط', target: 'تمام يا فندم، أستأذنك لحظات هتواصل مع المندوب هاتفياً دلوقتي أعرف مكانه بالظبط وهيوصلك خلال كام دقيقة.' },
      { incoming: 'تمام معاك', target: 'شكراً لانتظارك يا فندم، تواصلت مع المندوب وهو حالياً في شارع سيد ندى وهيوصل الفرع للاستلام خلال 5 دقائق بالظبط.' },
      { incoming: 'تمام شكراً جزيلاً', target: 'تحت أمر حضرتك دايماً، اتشرفت بتواصلك معنا ولو فيه أي استفسار آخر بلغني، شكراً لتواصلك مع دعم شركاء طلبات.' }
    ]
  },
  {
    id: 'UNI_06', dept: 'Universal', channel: 'rider', lang: 'EN', driver: 'Customer unreachable at drop-off', partner: 'TWSL / MBPK Fleet',
    greeting: 'Hello Rider! Welcome to talabat Rider Support, how can I help you today?',
    turns: [
      { incoming: 'Customer is not answering my calls at the drop-off location.', target: 'Let me check the order details real quick! Note: if the customer shows up, please inform us before handing over the order.' },
      { incoming: 'Okay sure, I will inform you first.', target: 'Thank you! Please wait for 3 minutes as I am going to call the customer from my side right now.' },
      { incoming: 'Okay waiting.', target: 'Thank you for waiting, I really appreciate your patience! The customer answered and is coming down to pick up the order now.' },
      { incoming: 'Great, got it thanks!', target: 'Happy to help! You can close the chat once done and rate our support. Thank you and Happy Delivering!' }
    ]
  }
];
