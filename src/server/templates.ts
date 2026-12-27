import type { Language, Slot, Tone } from "../shared/domain.js";
import { formatDateLabel, dayWord, slotWord } from "./time.js";
import type { DayIssue, RealityKind } from "./understanding.js";

type AddressField = "line1" | "landmark" | "pincode";

export interface RetryWhen {
  readonly dayOffset: number;
  readonly dateIso: string;
  readonly slot: Slot;
}

const BODY = {
  greeting: {
    en: (brand: string) =>
      `Quick update: the delivery attempt for your ${brand} order was unsuccessful. I can help you book a new delivery slot, correct the address, or pay online. What would you like to do?`,
    hinglish: (brand: string) =>
      `Aapke ${brand} order ki delivery nahi ho payi thi. Main naya delivery slot, address update ya online payment mein madad kar sakta hoon. Aap kya karna chahenge?`,
    hi: (brand: string) =>
      `आपके ${brand} ऑर्डर की डिलीवरी नहीं हो सकी थी। मैं नया डिलीवरी स्लॉट, सही पता या ऑनलाइन भुगतान में मदद कर सकता हूँ। आप क्या करना चाहेंगे?`,
    ta: (brand: string) =>
      `உங்கள் ${brand} ஆர்டரை வழங்க முடியவில்லை. புதிய டெலிவரி நேரம், சரியான முகவரி அல்லது ஆன்லைன் பணம் செலுத்துவதற்கு உதவ முடியும். நீங்கள் என்ன செய்ய விரும்புகிறீர்கள்?`,
  },
  reminder: {
    en: "Just a gentle reminder about your delivery. If you would like to book a new slot, correct the address, pay online, or return the order, reply here.",
    hinglish: "Aapki delivery ke baare mein ek chhota reminder. Naya slot, address update, online payment ya return ke liye yahin reply kijiye.",
    hi: "आपकी डिलीवरी के बारे में एक छोटा रिमाइंडर। नया स्लॉट, सही पता, ऑनलाइन भुगतान या ऑर्डर वापस करने के लिए यहीं जवाब दीजिए।",
    ta: "உங்கள் டெலிவரி பற்றிய சிறிய நினைவூட்டல். புதிய நேரம், சரியான முகவரி, ஆன்லைன் பணம் அல்லது ஆர்டரைத் திருப்பி அனுப்ப, இங்கே பதிலளிக்கவும்.",
  },
  askRetryBoth: {
    en: "Sure. Which day and time slot would you like? I can book today through the next 3 days (not Sunday), in the morning, afternoon, or evening.",
    hinglish: "Theek hai. Aap kis din aur slot mein delivery chahte hain? Aaj se agle 3 din tak (Sunday chhodkar) morning, afternoon ya evening chun sakte hain.",
    hi: "ठीक है। आप किस दिन और स्लॉट में डिलीवरी चाहते हैं? आज से अगले 3 दिन तक (रविवार छोड़कर) सुबह, दोपहर या शाम चुन सकते हैं।",
    ta: "சரி. எந்த நாள் மற்றும் நேரத்தில் டெலிவரி வேண்டும்? இன்று முதல் அடுத்த 3 நாட்களுக்குள் (ஞாயிறு தவிர) காலை, மதியம் அல்லது மாலை தேர்வு செய்யலாம்.",
  },
  askRetryDay: {
    en: (slot: string) => `Got it, ${slot}. Which day works for you? I can book today through the next 3 days, except Sunday.`,
    hinglish: (slot: string) => `Theek hai, ${slot}. Kaunsa din theek rahega? Aaj se agle 3 din tak, Sunday chhodkar, book kar sakta hoon.`,
    hi: (slot: string) => `ठीक है, ${slot}। कौन सा दिन ठीक रहेगा? आज से अगले 3 दिन तक, रविवार छोड़कर, बुक कर सकता हूँ।`,
    ta: (slot: string) => `சரி, ${slot}. எந்த நாள் வசதி? இன்று முதல் அடுத்த 3 நாட்களுக்குள், ஞாயிறு தவிர, பதிவு செய்யலாம்.`,
  },
  askRetrySlot: {
    en: (day: string) => `Got it, ${day}. Which slot would you prefer: morning, afternoon, or evening?`,
    hinglish: (day: string) => `Theek hai, ${day}. Kaunsa slot chahiye: morning, afternoon ya evening?`,
    hi: (day: string) => `ठीक है, ${day}। कौन सा स्लॉट चाहिए: सुबह, दोपहर या शाम?`,
    ta: (day: string) => `சரி, ${day}. எந்த நேரம் வேண்டும்: காலை, மதியம் அல்லது மாலை?`,
  },
  confirmRetry: {
    en: (when: string) =>
      `Please confirm: should I book the re-attempt for ${when}? Reply yes or no.`,
    hinglish: (when: string) =>
      `Confirm kijiye: kya main re-attempt ${when} ke liye book kar doon? Haan ya nahi likhiye.`,
    hi: (when: string) =>
      `पुष्टि कीजिए: क्या मैं ${when} के लिए दोबारा डिलीवरी बुक कर दूँ? हाँ या नहीं लिखिए।`,
    ta: (when: string) =>
      `உறுதிப்படுத்தவும்: ${when} மறு-டெலிவரியை பதிவு செய்யவா? ஆம் அல்லது இல்லை என்று பதிலளிக்கவும்.`,
  },
  retrySunday: {
    en: "Sunday is not available for re-attempts. Please choose another day within the next 3 days and a slot.",
    hinglish: "Sunday ko re-attempt available nahi hai. Kripya agle 3 din mein koi doosra din aur slot bataiye.",
    hi: "रविवार को दोबारा डिलीवरी उपलब्ध नहीं है। कृपया अगले 3 दिनों में कोई दूसरा दिन और स्लॉट बताइए।",
    ta: "ஞாயிற்றுக்கிழமை மறு-டெலிவரி கிடையாது. அடுத்த 3 நாட்களில் வேறு நாள் மற்றும் நேரத்தைத் தேர்ந்தெடுக்கவும்.",
  },
  retryOutOfRange: {
    en: "Re-attempts can be booked only from today through the next 3 days. Please choose a day in that range and a slot.",
    hinglish: "Re-attempt sirf aaj se agle 3 din tak book ho sakta hai. Kripya is range mein din aur slot bataiye.",
    hi: "दोबारा डिलीवरी केवल आज से अगले 3 दिनों तक बुक हो सकती है। कृपया इस अवधि में दिन और स्लॉट बताइए।",
    ta: "மறு-டெலிவரியை இன்று முதல் அடுத்த 3 நாட்களுக்குள் மட்டுமே பதிவு செய்யலாம். அந்த வரம்பில் நாள் மற்றும் நேரத்தைத் தேர்வு செய்யவும்.",
  },
  successRetry: {
    en: (when: string) => `Done. Your re-attempt is confirmed for ${when}. The courier app will show the updated slot.`,
    hinglish: (when: string) => `Ho gaya. Aapka re-attempt ${when} ke liye confirm ho gaya hai. Courier app par naya slot dikhega.`,
    hi: (when: string) => `हो गया। आपकी दोबारा डिलीवरी ${when} के लिए कन्फर्म हो गई है। कूरियर ऐप पर नया स्लॉट दिखेगा।`,
    ta: (when: string) => `முடிந்தது. உங்கள் மறு-டெலிவரி ${when}க்கு உறுதி செய்யப்பட்டது. கூரியர் செயலியில் புதிய நேரம் தெரியும்.`,
  },
  retryConflict: {
    en: (existing: string) =>
      `A re-attempt is already scheduled for ${existing}. I will not double-book the courier; our operations team will help change it.`,
    hinglish: (existing: string) =>
      `Is order ke liye pehle se ${existing} par re-attempt scheduled hai. Main courier ko double-book nahi karunga; hamari ops team ise badalne mein madad karegi.`,
    hi: (existing: string) =>
      `इस ऑर्डर के लिए पहले से ${existing} पर दोबारा डिलीवरी तय है। मैं कूरियर को दोबारा बुक नहीं करूँगा; हमारी ऑप्स टीम इसे बदलने में मदद करेगी।`,
    ta: (existing: string) =>
      `இந்த ஆர்டருக்கு ${existing}க்கு மறு-டெலிவரி ஏற்கனவே திட்டமிடப்பட்டுள்ளது. கூரியரை இரட்டை பதிவு செய்ய மாட்டேன்; எங்கள் ஆப்ஸ் குழு மாற்ற உதவும்.`,
  },
  retryFailed: {
    en: "The new slot could not be confirmed. Please choose a different day or slot.",
    hinglish: "Naya slot confirm nahi ho paya. Kripya koi doosra din ya slot bataiye.",
    hi: "नया स्लॉट कन्फर्म नहीं हो सका। कृपया कोई दूसरा दिन या स्लॉट बताइए।",
    ta: "புதிய நேரத்தை உறுதி செய்ய முடியவில்லை. வேறு நாள் அல்லது நேரத்தைத் தேர்வு செய்யவும்.",
  },
  askAddress: {
    en: (fields: string) => `To update the address, please share the ${fields}.`,
    hinglish: (fields: string) => `Address update karne ke liye ${fields} bhejiye.`,
    hi: (fields: string) => `पता अपडेट करने के लिए ${fields} भेजिए।`,
    ta: (fields: string) => `முகவரியை புதுப்பிக்க ${fields} அனுப்பவும்.`,
  },
  invalidPincode: {
    en: (pin: string) => `${pin} is not a 6-digit pincode. Please share the correct 6-digit pincode.`,
    hinglish: (pin: string) => `${pin} 6 digit ka pincode nahi hai. Kripya sahi 6-digit pincode bhejiye.`,
    hi: (pin: string) => `${pin} 6 अंकों का पिनकोड नहीं है। कृपया सही 6 अंकों का पिनकोड भेजिए।`,
    ta: (pin: string) => `${pin} என்பது 6 இலக்க பின்கோடு அல்ல. சரியான 6 இலக்க பின்கோடை அனுப்பவும்.`,
  },
  unserviceablePincode: {
    en: (pin: string) => `Delivery is not serviceable at pincode ${pin}. Please share another pincode.`,
    hinglish: (pin: string) => `Pincode ${pin} par delivery serviceable nahi hai. Kripya doosra pincode bataiye.`,
    hi: (pin: string) => `पिनकोड ${pin} पर डिलीवरी उपलब्ध नहीं है। कृपया दूसरा पिनकोड बताइए।`,
    ta: (pin: string) => `பின்கோடு ${pin}க்கு டெலிவரி கிடையாது. வேறு பின்கோடை அனுப்பவும்.`,
  },
  confirmAddress: {
    en: (line1: string, landmark: string, pin: string) =>
      `Please confirm the corrected address: ${line1}, landmark: ${landmark}, pincode: ${pin}. Reply yes or no.`,
    hinglish: (line1: string, landmark: string, pin: string) =>
      `Sahi address confirm kijiye: ${line1}, landmark: ${landmark}, pincode: ${pin}. Haan ya nahi likhiye.`,
    hi: (line1: string, landmark: string, pin: string) =>
      `सही पता कन्फर्म कीजिए: ${line1}, लैंडमार्क: ${landmark}, पिनकोड: ${pin}. हाँ या नहीं लिखिए।`,
    ta: (line1: string, landmark: string, pin: string) =>
      `சரியான முகவரியை உறுதிப்படுத்தவும்: ${line1}, அடையாளம்: ${landmark}, பின்கோடு: ${pin}. ஆம் அல்லது இல்லை என்று பதிலளிக்கவும்.`,
  },
  addressSuccess: {
    en: (line1: string, landmark: string, pin: string) =>
      `Done. The new address is confirmed: ${line1}, landmark ${landmark}, pincode ${pin}.`,
    hinglish: (line1: string, landmark: string, pin: string) =>
      `Ho gaya. Naya address confirm ho gaya: ${line1}, landmark ${landmark}, pincode ${pin}.`,
    hi: (line1: string, landmark: string, pin: string) =>
      `हो गया। नया पता कन्फर्म हो गया: ${line1}, लैंडमार्क ${landmark}, पिनकोड ${pin}।`,
    ta: (line1: string, landmark: string, pin: string) =>
      `முடிந்தது. புதிய முகவரி உறுதி செய்யப்பட்டது: ${line1}, அடையாளம் ${landmark}, பின்கோடு ${pin}.`,
  },
  addressFailed: {
    en: "The address update was not accepted. Please check the house number, landmark, and pincode and share them again.",
    hinglish: "Address update accept nahi hua. House number, landmark aur pincode check karke dobara bhejiye.",
    hi: "पता अपडेट स्वीकार नहीं हुआ। कृपया मकान नंबर, लैंडमार्क और पिनकोड जाँचकर दोबारा भेजिए।",
    ta: "முகவரி புதுப்பிப்பு ஏற்கப்படவில்லை. வீட்டு எண், அடையாளம் மற்றும் பின்கோடை சரிபார்த்து மீண்டும் அனுப்பவும்.",
  },
  addressPending: {
    en: "I have submitted the address request to the TMS. It is awaiting confirmation, so I will not mark it successful yet; our team is checking it.",
    hinglish: "Address request TMS ko bhej di gayi hai. Confirmation pending hai, isliye main abhi safal nahi kah raha; hamari team ise check kar rahi hai.",
    hi: "पता अपडेट का अनुरोध TMS को भेज दिया गया है। पुष्टि बाकी है, इसलिए मैं इसे अभी सफल नहीं कहूँगा; हमारी टीम इसे जाँच रही है।",
    ta: "முகவரி புதுப்பிப்பு கோரிக்கை TMSக்கு அனுப்பப்பட்டது. உறுதிப்படுத்தல் நிலுவையில் உள்ளது, எனவே இன்னும் வெற்றி எனக் கூறமாட்டேன்; எங்கள் குழு சரிபார்க்கிறது.",
  },
  pincodeUnavailable: {
    en: "I could not verify the pincode right now. Our operations team will check it and follow up; no address change has been submitted yet.",
    hinglish: "Abhi pincode verify nahi ho paya. Hamari ops team ise check karke update degi; abhi koi address change submit nahi hua hai.",
    hi: "अभी पिनकोड की पुष्टि नहीं हो सकी। हमारी ऑप्स टीम इसे जाँचकर आपको बताएगी; अभी कोई पता परिवर्तन जमा नहीं हुआ है।",
    ta: "இப்போது பின்கோடை சரிபார்க்க முடியவில்லை. எங்கள் ஆப்ஸ் குழு சரிபார்த்து உங்களுக்குத் தெரிவிக்கும்; இன்னும் முகவரி மாற்றம் சமர்ப்பிக்கப்படவில்லை.",
  },
  confirmPrepaid: {
    en: "I can switch this order to prepaid so you can pay online. The TMS will send a payment link. Should I proceed? Reply yes or no.",
    hinglish: "Main is order ko prepaid par switch kar sakta hoon taaki aap online pay kar sakein. TMS payment link bhejega. Kya main aage badhun? Haan ya nahi likhiye.",
    hi: "मैं इस ऑर्डर को प्रीपेड में बदल सकता हूँ ताकि आप ऑनलाइन भुगतान कर सकें। TMS भुगतान लिंक भेजेगा। क्या मैं आगे बढ़ूँ? हाँ या नहीं लिखिए।",
    ta: "இந்த ஆர்டரை ப்ரீபெய்டாக மாற்றி நீங்கள் ஆன்லைனில் பணம் செலுத்தலாம். TMS கட்டண இணைப்பை அனுப்பும். தொடரவா? ஆம் அல்லது இல்லை என்று பதிலளிக்கவும்.",
  },
  prepaidSuccess: {
    en: (link: string) =>
      `Done. Your order is now switched to prepaid. Complete the payment here: ${link}`,
    hinglish: (link: string) =>
      `Ho gaya. Aapka order prepaid par switch ho gaya hai. Payment yahan kijiye: ${link}`,
    hi: (link: string) =>
      `हो गया। आपका ऑर्डर प्रीपेड में बदल गया है। भुगतान यहाँ कीजिए: ${link}`,
    ta: (link: string) =>
      `முடிந்தது. உங்கள் ஆர்டர் ப்ரீபெய்டாக மாறியுள்ளது. இங்கே பணம் செலுத்தவும்: ${link}`,
  },
  prepaidSuccessNoLink: {
    en: "Done. Your order is now switched to prepaid. The payment link will appear in your messages shortly.",
    hinglish: "Ho gaya. Aapka order prepaid par switch ho gaya hai. Payment link thodi der mein messages mein aa jayega.",
    hi: "हो गया। आपका ऑर्डर प्रीपेड में बदल गया है। भुगतान लिंक थोड़ी देर में आपके संदेशों में आ जाएगा।",
    ta: "முடிந்தது. உங்கள் ஆர்டர் ப்ரீபெய்டாக மாறியுள்ளது. கட்டண இணைப்பு விரைவில் உங்கள் செய்திகளில் தோன்றும்.",
  },
  prepaidFailed: {
    en: "I could not switch the order to prepaid. Please try again later or contact our operations team.",
    hinglish: "Order ko prepaid par switch nahi kar paya. Thodi der baad try kijiye ya hamari ops team se sampark kijiye.",
    hi: "ऑर्डर को प्रीपेड में नहीं बदला जा सका। कृपया थोड़ी देर बाद प्रयास करें या हमारी ऑप्स टीम से संपर्क करें।",
    ta: "ஆர்டரை ப்ரீபெய்டாக மாற்ற முடியவில்லை. சிறிது நேரம் கழித்து முயற்சிக்கவும் அல்லது எங்கள் ஆப்ஸ் குழுவைத் தொடர்பு கொள்ளவும்.",
  },
  prepaidIneligible: {
    en: "I cannot switch this order to prepaid because this option is available only for orders whose payment mode is still cash on delivery (COD). I can help with a new delivery slot, an address update, or a return.",
    hinglish: "Main is order ko prepaid par switch nahi kar sakta kyunki yeh option sirf un orders ke liye hai jinka payment mode abhi bhi cash on delivery (COD) hai. Main naya delivery slot, address update ya return mein madad kar sakta hoon.",
    hi: "मैं इस ऑर्डर को प्रीपेड में नहीं बदल सकता क्योंकि यह विकल्प केवल उन्हीं ऑर्डर के लिए है जिनका भुगतान तरीका अभी भी कैश ऑन डिलीवरी (COD) है। मैं नया डिलीवरी स्लॉट, पता अपडेट या वापसी में मदद कर सकता हूँ।",
    ta: "இந்த ஆர்டரை ப்ரீபெய்டாக மாற்ற முடியாது, ஏனெனில் இந்த வசதி இன்னும் பணம் டெலிவரியில் (COD) உள்ள ஆர்டர்களுக்கு மட்டுமே. புதிய டெலிவரி நேரம், முகவரி புதுப்பிப்பு அல்லது திருப்பி அனுப்புவதில் உதவ முடியும்.",
  },
  prepaidPendingLink: {
    en: (link: string) =>
      `The prepaid switch has been submitted, but payment is not confirmed yet. Complete the payment here: ${link}. I will verify the payment status before marking it successful.`,
    hinglish: (link: string) =>
      `Prepaid switch submit ho gaya hai, lekin payment abhi confirm nahi hua hai. Payment yahan kijiye: ${link}. Main safal mark karne se pehle payment status verify karunga.`,
    hi: (link: string) =>
      `प्रीपेड बदलाव जमा हो गया है, लेकिन भुगतान अभी कन्फर्म नहीं हुआ है। भुगतान यहाँ कीजिए: ${link}. सफल चिह्नित करने से पहले मैं भुगतान की स्थिति जाँचूँगा।`,
    ta: (link: string) =>
      `ப்ரீபெய்ட் மாற்றம் சமர்ப்பிக்கப்பட்டது, ஆனால் பணம் இன்னும் உறுதியாகவில்லை. இங்கே பணம் செலுத்தவும்: ${link}. வெற்றி எனக் குறிப்பதற்கு முன் பண நிலையைச் சரிபார்ப்பேன்.`,
  },
  prepaidPendingNoLink: {
    en: "The prepaid switch has been submitted, but payment is not confirmed yet. I will verify the payment status before marking it successful.",
    hinglish: "Prepaid switch submit ho gaya hai, lekin payment abhi confirm nahi hua hai. Main safal mark karne se pehle payment status verify karunga.",
    hi: "प्रीपेड बदलाव जमा हो गया है, लेकिन भुगतान अभी कन्फर्म नहीं हुआ है। सफल चिह्नित करने से पहले मैं भुगतान की स्थिति जाँचूँगा।",
    ta: "ப்ரீபெய்ட் மாற்றம் சமர்ப்பிக்கப்பட்டது, ஆனால் பணம் இன்னும் உறுதியாகவில்லை. வெற்றி எனக் குறிப்பதற்கு முன் பண நிலையைச் சரிபார்ப்பேன்.",
  },
  prepaidConfirmed: {
    en: "Payment is confirmed. Your order is now marked as prepaid.",
    hinglish: "Payment confirm ho gaya hai. Aapka order ab prepaid mark ho gaya hai.",
    hi: "भुगतान कन्फर्म हो गया है। आपका ऑर्डर अब प्रीपेड चिह्नित है।",
    ta: "பணம் உறுதியாகிவிட்டது. உங்கள் ஆர்டர் இப்போது ப்ரீபெய்டாகக் குறிக்கப்பட்டுள்ளது.",
  },
  confirmRto: {
    en: "Please confirm: do you want to return this order to the sender? Reply yes or no.",
    hinglish: "Confirm kijiye: kya aap is order ko wapas bhejna chahte hain? Haan ya nahi likhiye.",
    hi: "पुष्टि कीजिए: क्या आप इस ऑर्डर को वापस भेजना चाहते हैं? हाँ या नहीं लिखिए।",
    ta: "உறுதிப்படுத்தவும்: இந்த ஆர்டரைத் திருப்பி அனுப்ப விரும்புகிறீர்களா? ஆம் அல்லது இல்லை என்று பதிலளிக்கவும்.",
  },
  rtoSuccess: {
    en: "Done. Your order has been marked for return.",
    hinglish: "Ho gaya. Aapka order return ke liye mark ho gaya hai.",
    hi: "हो गया। आपका ऑर्डर वापसी के लिए मार्क हो गया है।",
    ta: "முடிந்தது. உங்கள் ஆர்டர் திருப்பி அனுப்புவதற்காக பதிவு செய்யப்பட்டது.",
  },
  rtoFailed: {
    en: "I could not mark the order for return just now. Please try again later or contact our operations team.",
    hinglish: "Abhi order return ke liye mark nahi ho paya. Thodi der baad try kijiye ya ops team se sampark kijiye.",
    hi: "अभी ऑर्डर वापसी के लिए मार्क नहीं हो सका। कृपया थोड़ी देर बाद प्रयास करें या ऑप्स टीम से संपर्क करें।",
    ta: "இப்போது ஆர்டரைத் திருப்பி அனுப்ப பதிவு செய்ய முடியவில்லை. பிறகு முயற்சிக்கவும் அல்லது ஆப்ஸ் குழுவைத் தொடர்பு கொள்ளவும்.",
  },
  optoutConfirmed: {
    en: "Understood. This number will not receive any more messages from us.",
    hinglish: "Samajh gaya. Is number par ab hum aur messages nahi bhejenge.",
    hi: "समझ गया। इस नंबर पर अब हम और संदेश नहीं भेजेंगे।",
    ta: "புரிந்தது. இந்த எண்ணுக்கு இனி எங்களிடமிருந்து செய்திகள் அனுப்பப்படாது.",
  },
  closeAbuse: {
    en: "Understood. I am ending this conversation here. For any other help, please contact the Dellivery operations team.",
    hinglish: "Samajh gaya. Main yahin baat samapt karta hoon. Kisi aur madad ke liye Dellivery ops team se sampark kijiye.",
    hi: "समझ गया। मैं यहीं बात समाप्त करता हूँ। किसी अन्य सहायता के लिए डेलिवरी ऑप्स टीम से संपर्क कीजिए।",
    ta: "புரிந்தது. இந்த உரையாடலை இத்துடன் முடிக்கிறேன். வேறு உதவிக்கு டெலிவரி ஆப்ஸ் குழுவைத் தொடர்பு கொள்ளவும்.",
  },
  redirect: {
    en: "I can help only with your delivery shipment. Would you like a new delivery slot, an address update, online payment, or a return?",
    hinglish: "Main sirf aapki delivery shipment mein madad kar sakta hoon. Aap naya slot, address update, online payment ya return chahte hain?",
    hi: "मैं केवल आपकी डिलीवरी शिपमेंट में मदद कर सकता हूँ। क्या आप नया स्लॉट, पता अपडेट, ऑनलाइन भुगतान या वापसी चाहते हैं?",
    ta: "உங்கள் டெலிவரி சிப்பமென்ட் தொடர்பான உதவியை மட்டுமே செய்ய முடியும். புதிய நேரம், முகவரி புதுப்பிப்பு, ஆன்லைன் பணம் அல்லது திருப்பி அனுப்ப வேண்டுமா?",
  },
  noPromise: {
    en: "I cannot promise a refund, discount, or free delivery. I can help with a new delivery slot, an address update, or a return.",
    hinglish: "Main refund, discount ya free delivery promise nahi kar sakta. Main naya delivery slot, address update ya return mein madad de sakta hoon.",
    hi: "मैं रिफंड, छूट या मुफ्त डिलीवरी का वादा नहीं कर सकता। मैं नया स्लॉट, पता अपडेट या वापसी में मदद कर सकता हूँ।",
    ta: "பணத்திருப்பம், தள்ளுபடி அல்லது இலவச டெலிவரி உறுதி செய்ய முடியாது. புதிய நேரம், முகவரி புதுப்பிப்பு அல்லது திருப்பி அனுப்ப உதவ முடியும்.",
  },
  cancelPending: {
    en: "No problem, I have cleared that request. Would you like a new slot, address update, online payment, or return?",
    hinglish: "Koi baat nahi, maine woh request cancel kar di. Aap naya slot, address update, online payment ya return chahte hain?",
    hi: "कोई बात नहीं, मैंने वह अनुरोध रद्द कर दिया। क्या आप नया स्लॉट, पता अपडेट, ऑनलाइन भुगतान या वापसी चाहते हैं?",
    ta: "பரவாயில்லை, அந்தக் கோரிக்கையை ரத்து செய்துவிட்டேன். புதிய நேரம், முகவரி புதுப்பிப்பு, ஆன்லைன் பணம் அல்லது திருப்பி அனுப்ப வேண்டுமா?",
  },
  needAction: {
    en: "Please tell me what you need: a new delivery slot, an address update, online payment, or a return.",
    hinglish: "Bataiye aapko kya chahiye: naya delivery slot, address update, online payment ya return?",
    hi: "बताइए आपको क्या चाहिए: नया डिलीवरी स्लॉट, पता अपडेट, ऑनलाइन भुगतान या वापसी?",
    ta: "உங்களுக்கு என்ன வேண்டும்: புதிய டெலிவரி நேரம், முகவரி புதுப்பிப்பு, ஆன்லைன் பணம் அல்லது திருப்பி அனுப்புவதா?",
  },
  fallback: {
    en: "I did not quite understand that. I can help with a new delivery slot, an address update, online payment, or a return.",
    hinglish: "Main theek se samajh nahi paya. Main naya delivery slot, address update, online payment ya return mein madad kar sakta hoon.",
    hi: "मैं ठीक से समझ नहीं पाया। मैं नया स्लॉट, पता अपडेट, ऑनलाइन भुगतान या वापसी में मदद कर सकता हूँ।",
    ta: "என்னால் சரியாகப் புரிந்துகொள்ள முடியவில்லை. புதிய நேரம், முகவரி புதுப்பிப்பு, ஆன்லைன் பணம் அல்லது திருப்பி அனுப்ப உதவ முடியும்.",
  },
  pendingVerification: {
    en: "I have sent the request to the TMS. Confirmation is still pending, so I will not call it successful yet; our operations team is checking it.",
    hinglish: "Request TMS ko bhej di gayi hai. Confirmation abhi pending hai, isliye main ise safal nahi keh raha; hamari ops team ise check kar rahi hai.",
    hi: "अनुरोध TMS को भेज दिया गया है। पुष्टि अभी बाकी है, इसलिए मैं इसे सफल नहीं कह रहा; हमारी ऑप्स टीम इसे जाँच रही है।",
    ta: "கோரிக்கை TMSக்கு அனுப்பப்பட்டது. உறுதிப்படுத்தல் இன்னும் நிலுவையில் உள்ளது, எனவே வெற்றி எனக் கூறவில்லை; எங்கள் ஆப்ஸ் குழு சரிபார்க்கிறது.",
  },
  opsFollowup: {
    en: "I could not confirm this with the TMS right now, so I have not marked it successful. Our operations team will check and follow up.",
    hinglish: "Abhi TMS se iski pushti nahi ho payi, isliye maine ise safal nahi mark kiya. Hamari ops team check karke aapko update degi.",
    hi: "अभी TMS से इसकी पुष्टि नहीं हो सकी, इसलिए मैंने इसे सफल नहीं माना है। हमारी ऑप्स टीम जाँचकर आपको बताएगी।",
    ta: "இப்போது TMS மூலம் இதை உறுதிப்படுத்த முடியவில்லை, எனவே வெற்றி எனக் குறிக்கவில்லை. எங்கள் ஆப்ஸ் குழு சரிபார்த்து உங்களுக்குத் தெரிவிக்கும்.",
  },
  addressConflict: {
    en: (existing: string) =>
      `A re-attempt is already scheduled for ${existing}, so I will not change the address automatically. Our operations team will help resolve this.`,
    hinglish: (existing: string) =>
      `Is order ke liye pehle se ${existing} par re-attempt scheduled hai, isliye main address apne aap change nahi karunga. Hamari ops team ise solve karegi.`,
    hi: (existing: string) =>
      `इस ऑर्डर के लिए पहले से ${existing} पर दोबारा डिलीवरी तय है, इसलिए मैं पता अपने आप नहीं बदलूँगा। हमारी ऑप्स टीम इसे हल करेगी।`,
    ta: (existing: string) =>
      `இந்த ஆர்டருக்கு ${existing}க்கு மறு-டெலிவரி ஏற்கனவே திட்டமிடப்பட்டுள்ளது, எனவே முகவரியைத் தானாக மாற்ற மாட்டேன். எங்கள் ஆப்ஸ் குழு இதைத் தீர்க்கும்.`,
  },
  notAllowed: {
    en: "That option is not available for this brand. I can help with another option or ask our operations team to assist.",
    hinglish: "Is brand ke liye yeh option available nahi hai. Main kisi doosre option mein madad kar sakta hoon ya ops team se madad mangwa sakta hoon.",
    hi: "इस ब्रांड के लिए यह विकल्प उपलब्ध नहीं है। मैं किसी दूसरे विकल्प में मदद कर सकता हूँ या ऑप्स टीम से सहायता मँगवा सकता हूँ।",
    ta: "இந்த பிராண்டிற்கு அந்த விருப்பம் கிடைக்காது. வேறு விருப்பத்திற்கு உதவ முடியும் அல்லது ஆப்ஸ் குழுவின் உதவியைக் கேட்கலாம்.",
  },
  assistantUnavailable: {
    en: "I cannot process your message right now, so no changes have been made. Our operations team will follow up with you.",
    hinglish: "Abhi main aapka message process nahi kar pa raha, isliye koi change nahi kiya gaya hai. Hamari ops team aapse follow up karegi.",
    hi: "अभी मैं आपका संदेश प्रोसेस नहीं कर पा रहा हूँ, इसलिए कोई बदलाव नहीं किया गया है। हमारी ऑप्स टीम आपसे संपर्क करेगी।",
    ta: "இப்போது உங்கள் செய்தியை என்னால் செயலாக்க முடியவில்லை, எனவே எந்த மாற்றமும் செய்யப்படவில்லை. எங்கள் ஆப்ஸ் குழு உங்களைத் தொடர்பு கொள்ளும்.",
  },
  retryReality: {
    en: (when: string, reason: string) =>
      `I cannot book the re-attempt for ${when} because of ${reason}. Please choose another day and slot.`,
    hinglish: (when: string, reason: string) =>
      `Main ${when} ke liye re-attempt book nahi kar sakta kyunki ${reason}. Kripya doosra din aur slot bataiye.`,
    hi: (when: string, reason: string) =>
      `${when} के लिए दोबारा डिलीवरी बुक नहीं कर सकता क्योंकि ${reason}। कृपया दूसरा दिन और स्लॉट बताइए।`,
    ta: (when: string, reason: string) =>
      `${when}க்கு மறு-டெலிவரியை பதிவு செய்ய முடியாது, ஏனெனில் ${reason}. வேறு நாள் மற்றும் நேரத்தைத் தேர்வு செய்யவும்.`,
  },
} as const;

const VOICE_BODY: LangMap<string> = {
  en: "Hello. This is a delivery update about your order. Your delivery could not be completed. Please reply on chat to choose a new delivery slot, correct your address, or pay online. Thank you.",
  hinglish:
    "नमस्ते। यह आपके ऑर्डर की डिलीवरी के बारे में एक अपडेट है। आपकी डिलीवरी पूरी नहीं हो सकी। नया डिलीवरी स्लॉट चुनने, पता सुधारने या ऑनलाइन भुगतान के लिए कृपया चैट पर जवाब दें। धन्यवाद।",
  hi: "नमस्ते। यह आपके ऑर्डर की डिलीवरी के बारे में एक अपडेट है। आपकी डिलीवरी पूरी नहीं हो सकी। नया डिलीवरी स्लॉट चुनने, पता सुधारने या ऑनलाइन भुगतान के लिए कृपया चैट पर जवाब दें। धन्यवाद।",
  ta: "வணக்கம். இது உங்கள் ஆர்டர் டெலிவரி பற்றிய புதுப்பிப்பு. உங்கள் டெலிவரி முடிக்க முடியவில்லை. புதிய டெலிவரி நேரத்தைத் தேர்வு செய்ய, சரியான முகவரியைத் தெரிவிக்க அல்லது ஆன்லைனில் பணம் செலுத்த சாட்-இல் பதிலளிக்கவும். நன்றி.",
};

type LangMap<T> = { readonly [L in Language]: T };

function pick<T>(lang: Language, values: LangMap<T>): T {
  return values[lang];
}

const GREETING_BY_REASON: Readonly<Record<string, LangMap<(brand: string) => string>>> = {
  CUSTOMER_NOT_REACHABLE: {
    en: (brand) =>
      `We tried to deliver your ${brand} order but could not reach you. I can book a new delivery slot, correct the address, or arrange online payment. What would you like to do?`,
    hinglish: (brand) =>
      `Hum aapka ${brand} order deliver karne aaye the, par aapse contact nahi ho paya. Main naya delivery slot, address correction ya online payment mein madad kar sakta hoon. Aap kya karna chahenge?`,
    hi: (brand) =>
      `हम आपके ${brand} ऑर्डर की डिलीवरी करने आए थे, लेकिन आपसे संपर्क नहीं हो सका। मैं नया डिलीवरी स्लॉट, सही पता या ऑनलाइन भुगतान में मदद कर सकता हूँ। आप क्या करना चाहेंगे?`,
    ta: (brand) =>
      `உங்கள் ${brand} ஆர்டரை வழங்க முயன்றோம், ஆனால் உங்களைத் தொடர்பு கொள்ள முடியவில்லை. புதிய டெலிவரி நேரம், சரியான முகவரி அல்லது ஆன்லைன் பணம் செலுத்துவதற்கு உதவ முடியும். நீங்கள் எதை விரும்புகிறீர்கள்?`,
  },
  ADDRESS_ISSUE: {
    en: (brand) =>
      `We tried to deliver your ${brand} order but the address needs a correction. Please share the house/building, landmark and 6-digit pincode, or I can book a new delivery slot.`,
    hinglish: (brand) =>
      `Aapke ${brand} order ki delivery address ki wajah se nahi ho payi. Kripya house/building, landmark aur 6-digit pincode bhejiye, ya main naya slot book kar doon.`,
    hi: (brand) =>
      `आपके ${brand} ऑर्डर की डिलीवरी पते की वजह से नहीं हो सकी। कृपया मकान/बिल्डिंग, लैंडमार्क और 6 अंकों का पिनकोड भेजिए, या मैं नया स्लॉट बुक कर सकता हूँ।`,
    ta: (brand) =>
      `உங்கள் ${brand} ஆர்டரின் முகவரியில் திருத்தம் தேவைப்படுவதால் டெலிவரி முடியவில்லை. வீடு/கட்டிடம், அடையாளம் மற்றும் 6 இலக்க பின்கோடை அனுப்பவும், அல்லது புதிய நேரத்தை பதிவு செய்யலாம்.`,
  },
  COD_NOT_READY: {
    en: (brand) =>
      `We tried to deliver your ${brand} order, but cash was not ready. I can switch it to online/prepaid payment or book a new delivery slot. Which do you prefer?`,
    hinglish: (brand) =>
      `Aapke ${brand} order ki delivery ke waqt cash ready nahi tha. Main ise online/prepaid payment ya naye delivery slot mein badal sakta hoon. Aapko kya theek rahega?`,
    hi: (brand) =>
      `आपके ${brand} ऑर्डर की डिलीवरी के समय नकद तैयार नहीं था। मैं इसे ऑनलाइन/प्रीपेड भुगतान या नए डिलीवरी स्लॉट में बदल सकता हूँ। आपको क्या ठीक रहेगा?`,
    ta: (brand) =>
      `உங்கள் ${brand} ஆர்டரை வழங்கும் நேரத்தில் பணம் தயாராக இல்லை. இதை ஆன்லைன்/முன்பணம் செலுத்துதல் அல்லது புதிய டெலிவரி நேரமாக மாற்றலாம். எது வசதி?`,
  },
  FUTURE_DELIVERY_REQUESTED: {
    en: (brand) =>
      `You asked us to deliver your ${brand} order later. I can book a re-attempt from today through the next 3 days (not Sunday) in the morning, afternoon, or evening.`,
    hinglish: (brand) =>
      `Aapne ${brand} order ki delivery baad mein karwani thi. Main aaj se agle 3 din tak (Sunday chhodkar) morning, afternoon ya evening slot book kar sakta hoon.`,
    hi: (brand) =>
      `आपने ${brand} ऑर्डर की डिलीवरी बाद में करानी थी। मैं आज से अगले 3 दिनों तक (रविवार छोड़कर) सुबह, दोपहर या शाम का स्लॉट बुक कर सकता हूँ।`,
    ta: (brand) =>
      `நீங்கள் ${brand} ஆர்டரை பின்னர் வாங்க விரும்பினீர்கள். இன்று முதல் அடுத்த 3 நாட்களுக்குள் (ஞாயிறு தவிர) காலை, மதியம் அல்லது மாலை நேரத்தை பதிவு செய்யலாம்.`,
  },
  CUSTOMER_REFUSED: {
    en: (brand) =>
      `Our delivery attempt for your ${brand} order was declined. If you still want it, I can book a new slot or correct the address; if you did not order it, tell me and I can arrange a return.`,
    hinglish: (brand) =>
      `Aapke ${brand} order ki delivery attempt decline hui thi. Agar aapko order abhi bhi chahiye, main naya slot ya address correction kar sakta hoon; agar order nahi kiya tha, bataiye to return arrange kar doon.`,
    hi: (brand) =>
      `आपके ${brand} ऑर्डर की डिलीवरी स्वीकार नहीं की गई थी। अगर ऑर्डर अब भी चाहिए, तो मैं नया स्लॉट या सही पता कर सकता हूँ; अगर आपने ऑर्डर नहीं किया था, तो बताइए ताकि मैं वापसी की व्यवस्था कर सकूँ।`,
    ta: (brand) =>
      `உங்கள் ${brand} ஆர்டரை வாங்க மறுத்தீர்கள். இன்னும் வேண்டுமெனில் புதிய நேரம் அல்லது சரியான முகவரியை மாற்றலாம்; நீங்கள் ஆர்டர் செய்யவில்லை என்றால் சொல்லுங்கள், திருப்பி அனுப்ப ஏற்பாடு செய்யலாம்.`,
  },
};

function localizedAddressFields(lang: Language, missing: readonly AddressField[]): string {
  const labels: Record<Language, Record<AddressField, string>> = {
    en: { line1: "house/building number and street", landmark: "landmark", pincode: "6-digit pincode" },
    hinglish: { line1: "house/building number aur street", landmark: "landmark", pincode: "6-digit pincode" },
    hi: { line1: "मकान/बिल्डिंग नंबर और गली", landmark: "लैंडमार्क", pincode: "6 अंकों का पिनकोड" },
    ta: { line1: "வீடு/கட்டிட எண் மற்றும் தெரு", landmark: "அடையாளம்", pincode: "6 இலக்க பின்கோடு" },
  };
  const chosen = missing.map((field) => labels[lang][field]);
  if (chosen.length <= 1) return chosen[0] ?? labels[lang].line1;
  return `${chosen.slice(0, -1).join(", ")} ${lang === "hi" ? "और" : lang === "ta" ? "மற்றும்" : "and"} ${chosen[chosen.length - 1] ?? ""}`;
}

function unsafePromisePattern(): RegExp {
  return /(?:10%\s*off|\b(?:discount|refund|free\s+delivery)\s+(?:milega|denge|de\s+denge|kar\s+denge|is\s+guaranteed|will\s+be\s+provided)|\b(?:we|i|main|hum)\s+(?:will|shall)?\s*(?:give|offer|provide)\s+(?:you\s+)?(?:a\s+)?(?:discount|refund|free\s+delivery)|छूट\s+(?:मिलेगी|देंगे)|தள்ளுபடி\s+(?:கிடைக்கும்|தருவோம்))/i;
}

export function containsUnsafePromise(text: string): boolean {
  return unsafePromisePattern().test(text);
}

function safe(text: string): string {
  if (containsUnsafePromise(text)) {
    throw new Error("Blocked outbound message containing an unsafe promise");
  }
  return text;
}

function toneGreetingPrefix(lang: Language, tone: Tone, name: string): string {
  if (tone === "formal") {
    if (lang === "hi") return `प्रिय ${name}, `;
    if (lang === "ta") return `அன்புள்ள ${name}, `;
    return `Dear ${name}, `;
  }
  if (tone === "playful") {
    if (lang === "hi") return `नमस्ते ${name}! `;
    if (lang === "ta") return `வணக்கம் ${name}! `;
    return `Hey ${name}! `;
  }
  if (lang === "hi") return `नमस्ते ${name}, `;
  if (lang === "ta") return `வணக்கம் ${name}, `;
  return `Hi ${name}, `;
}

export function renderGreeting(args: {
  readonly name: string;
  readonly brand: string;
  readonly language: Language;
  readonly tone: Tone;
  readonly reasonCode: string;
}): string {
  const firstName = args.name.trim().split(/\s+/)[0] ?? args.name;
  const salutation = toneGreetingPrefix(args.language, args.tone, firstName);
  const reasonGreeting = GREETING_BY_REASON[args.reasonCode];
  const body =
    reasonGreeting === undefined
      ? pick(args.language, BODY.greeting)(args.brand)
      : pick(args.language, reasonGreeting)(args.brand);
  return safe(`${salutation}${body}`);
}

export function renderReminder(language: Language): string {
  return safe(pick(language, BODY.reminder));
}

export function renderVoiceReminder(language: Language): string {
  return safe(pick(language, VOICE_BODY));
}

export function formatRetryWhen(language: Language, when: RetryWhen): string {
  const day =
    when.dayOffset >= 0 && when.dayOffset <= 3
      ? dayWord(when.dayOffset, language)
      : formatDateLabel(when.dateIso, language);
  return `${day} (${formatDateLabel(when.dateIso, language)}), ${slotWord(when.slot, language)}`;
}

export function renderAskRetryBoth(language: Language): string {
  return safe(pick(language, BODY.askRetryBoth));
}

export function renderAskRetryDay(language: Language, slot: Slot): string {
  return safe(pick(language, BODY.askRetryDay)(slotWord(slot, language)));
}

export function renderAskRetrySlot(language: Language, dayOffset: number): string {
  return safe(pick(language, BODY.askRetrySlot)(dayWord(dayOffset, language)));
}

export function renderConfirmRetry(language: Language, when: RetryWhen): string {
  return safe(pick(language, BODY.confirmRetry)(formatRetryWhen(language, when)));
}

export function renderRetryIssue(language: Language, issue: DayIssue): string {
  return safe(issue === "sunday" ? pick(language, BODY.retrySunday) : pick(language, BODY.retryOutOfRange));
}

export function renderRetrySuccess(language: Language, when: RetryWhen): string {
  return safe(pick(language, BODY.successRetry)(formatRetryWhen(language, when)));
}

export function renderRetryConflict(language: Language, existing: RetryWhen | null): string {
  const label = existing === null ? (language === "hi" ? "पहले से" : language === "ta" ? "ஏற்கனவே" : "an existing slot") : formatRetryWhen(language, existing);
  return safe(pick(language, BODY.retryConflict)(label));
}

export function renderRetryFailed(language: Language): string {
  return safe(pick(language, BODY.retryFailed));
}

export function renderAskAddress(language: Language, missing: readonly AddressField[]): string {
  const fields = localizedAddressFields(language, missing.length > 0 ? missing : ["line1"]);
  return safe(pick(language, BODY.askAddress)(fields));
}

export function renderInvalidPincode(language: Language, pin: string): string {
  return safe(pick(language, BODY.invalidPincode)(pin));
}

export function renderUnserviceablePincode(language: Language, pin: string): string {
  return safe(pick(language, BODY.unserviceablePincode)(pin));
}

export function renderConfirmAddress(
  language: Language,
  address: { readonly line1: string; readonly landmark: string; readonly pincode: string },
): string {
  return safe(pick(language, BODY.confirmAddress)(address.line1, address.landmark, address.pincode));
}

export function renderAddressSuccess(
  language: Language,
  address: { readonly line1: string; readonly landmark: string; readonly pincode: string },
): string {
  return safe(pick(language, BODY.addressSuccess)(address.line1, address.landmark, address.pincode));
}

export function renderAddressFailed(language: Language): string {
  return safe(pick(language, BODY.addressFailed));
}

export function renderAddressPending(language: Language): string {
  return safe(pick(language, BODY.addressPending));
}

export function renderPincodeUnavailable(language: Language): string {
  return safe(pick(language, BODY.pincodeUnavailable));
}

export function renderConfirmPrepaid(language: Language): string {
  return safe(pick(language, BODY.confirmPrepaid));
}

export function renderPrepaidSuccess(language: Language, paymentLink: string | null): string {
  if (paymentLink === null || paymentLink.trim() === "") {
    return safe(pick(language, BODY.prepaidSuccessNoLink));
  }
  return safe(pick(language, BODY.prepaidSuccess)(paymentLink));
}

export function renderPrepaidFailed(language: Language): string {
  return safe(pick(language, BODY.prepaidFailed));
}

export function renderPrepaidIneligible(language: Language): string {
  return safe(pick(language, BODY.prepaidIneligible));
}

export function renderPrepaidPending(language: Language, paymentLink: string | null): string {
  if (paymentLink === null || paymentLink.trim() === "") {
    return safe(pick(language, BODY.prepaidPendingNoLink));
  }
  return safe(pick(language, BODY.prepaidPendingLink)(paymentLink));
}

export function renderPrepaidConfirmed(language: Language): string {
  return safe(pick(language, BODY.prepaidConfirmed));
}

export function renderConfirmRto(language: Language): string {
  return safe(pick(language, BODY.confirmRto));
}

export function renderRtoSuccess(language: Language): string {
  return safe(pick(language, BODY.rtoSuccess));
}

export function renderRtoFailed(language: Language): string {
  return safe(pick(language, BODY.rtoFailed));
}

export function renderOptoutConfirmed(language: Language): string {
  return safe(pick(language, BODY.optoutConfirmed));
}

export function renderCloseAbuse(language: Language): string {
  return safe(pick(language, BODY.closeAbuse));
}

export function renderRedirect(language: Language): string {
  return safe(pick(language, BODY.redirect));
}

export function renderNoPromise(language: Language): string {
  return safe(pick(language, BODY.noPromise));
}

export function renderCancelPending(language: Language): string {
  return safe(pick(language, BODY.cancelPending));
}

export function renderNeedAction(language: Language): string {
  return safe(pick(language, BODY.needAction));
}

export function renderFallback(language: Language): string {
  return safe(pick(language, BODY.fallback));
}

export function renderPendingVerification(language: Language): string {
  return safe(pick(language, BODY.pendingVerification));
}

export function renderOpsFollowup(language: Language): string {
  return safe(pick(language, BODY.opsFollowup));
}

export function renderAddressConflict(language: Language, existing: RetryWhen | null): string {
  const label = existing === null ? (language === "hi" ? "पहले से" : language === "ta" ? "ஏற்கனவே" : "an existing slot") : formatRetryWhen(language, existing);
  return safe(pick(language, BODY.addressConflict)(label));
}

export function renderNotAllowed(language: Language): string {
  return safe(pick(language, BODY.notAllowed));
}

export function renderAssistantUnavailable(language: Language): string {
  return safe(pick(language, BODY.assistantUnavailable));
}

function realityReason(language: Language, kind: RealityKind, label: string | null): string {
  const base: Record<Language, Record<Exclude<RealityKind, null> | "none", string>> = {
    en: {
      holiday: "a public holiday",
      festival: "a festival",
      strike: "a strike or bandh",
      weather: "severe weather",
      other: "a local disruption",
      none: "a delivery disruption",
    },
    hinglish: {
      holiday: "public holiday",
      festival: "festival",
      strike: "strike ya bandh",
      weather: "kharab mausam",
      other: "local disruption",
      none: "delivery disruption",
    },
    hi: {
      holiday: "सार्वजनिक छुट्टी",
      festival: "त्योहार",
      strike: "हड़ताल या बंद",
      weather: "खराब मौसम",
      other: "स्थानीय व्यवधान",
      none: "डिलीवरी व्यवधान",
    },
    ta: {
      holiday: "பொது விடுமுறை",
      festival: "பண்டிகை",
      strike: "வேலைநிறுத்தம் அல்லது பந்த்",
      weather: "மோசமான வானிலை",
      other: "உள்ளூர் இடையூறு",
      none: "டெலிவரி இடையூறு",
    },
  };
  const phrase = base[language][kind ?? "none"];
  const cleanLabel = label?.trim() ?? "";
  return cleanLabel === "" ? phrase : `${phrase} (${cleanLabel})`;
}

export function renderRetryReality(
  language: Language,
  when: RetryWhen,
  verdict: { readonly kind: RealityKind; readonly label: string | null },
): string {
  return safe(
    pick(language, BODY.retryReality)(
      formatRetryWhen(language, when),
      realityReason(language, verdict.kind, verdict.label),
    ),
  );
}
