"use strict";
// Only translate known interface strings. Never translate vault data.
const hindi = {
  "Connect":"जोड़ें","Fingerprint":"फ़िंगरप्रिंट","1 min":"1 मिनट","5 min":"5 मिनट","15 min":"15 मिनट",
  "If filling stops working: turn on “Autostart” and set Battery saver to “No restrictions”.":"ऑटोफ़िल रुकने पर “Autostart” चालू करें और Battery saver में “No restrictions” चुनें।",
  "Another app, home, or screen off":"दूसरा ऐप, होम स्क्रीन या स्क्रीन बंद",
  "Enter your master password to turn it on":"चालू करने के लिए मास्टर पासवर्ड डालें",
  "Gets each login's icon from its website, as a browser would. Those sites, their file servers and your network can tell which sites you have logins for.":"हर लॉगिन का आइकन उसकी वेबसाइट से आता है। वेबसाइट, उसके सर्वर और आपके नेटवर्क को पता चल सकता है कि आप किन साइटों पर लॉगिन करते हैं।",
  "View and copy only: this app never changes your vault in Google Drive. To disconnect this phone, open Google Drive above.":"सिर्फ़ देख और कॉपी कर सकते हैं। Google Drive का वॉल्ट नहीं बदलता। फ़ोन हटाने के लिए ऊपर Google Drive खोलें।",
  "The whole Google account: Drive, Gmail and Photos together.":"Google खाते का कुल स्टोरेज, जिसमें Drive, Gmail और Photos शामिल हैं।",
  "Notiq in your Drive":"आपकी Drive में Notiq","PCs that have synced":"सिंक किए गए कंप्यूटर",
  "A PC stays here until it is removed in Notiq on a PC: Settings, Vault, Sync, Devices.":"कंप्यूटर हटाने के लिए कंप्यूटर पर Notiq खोलें और Settings → Vault → Sync → Devices में जाएँ।",
  "This phone only reads from Google Drive. It never changes anything there.":"फ़ोन Google Drive से सिर्फ़ पढ़ता है। वहाँ कुछ भी नहीं बदलता।",
  "Disconnect Google Drive?":"Google Drive हटाएँ?",
  "Removes the vault and fingerprint unlock from this phone. Google Drive and your PCs stay as they are.":"इस फ़ोन से वॉल्ट और फ़िंगरप्रिंट अनलॉक हट जाएँगे। Google Drive और कंप्यूटर पर कुछ नहीं बदलेगा।",
  "If the copy on this phone is damaged, leave it empty.":"अगर फ़ोन की कॉपी खराब है तो इसे खाली छोड़ें।",
  "Test build: use a test vault only":"टेस्ट बिल्ड में सिर्फ़ टेस्ट वॉल्ट इस्तेमाल करें",
  "Copy username":"उपयोगकर्ता नाम कॉपी करें","Today":"आज","Earlier":"पहले",
  "Syncing…":"सिंक हो रहा है…","Synced":"सिंक हुआ","Open Chrome":"Chrome खोलें","Off":"बंद",
  "Turn off secret verification first.":"पहले गुप्त जानकारी का सत्यापन बंद करें।",
  "Downloading your vault…":"वॉल्ट डाउनलोड हो रहा है…","Your vault is on this phone.":"वॉल्ट इस फ़ोन पर आ गया।",
  "Waiting for your fingerprint…":"फ़िंगरप्रिंट का इंतज़ार है…","Up to date.":"सिंक पूरा हुआ।",
  "Generate passwords and check vault health in Tools.":"टूल में पासवर्ड बनाएँ और वॉल्ट की जाँच करें।",
  "Test Android autofill with a demo login.":"डेमो लॉगिन से Android ऑटोफ़िल जाँचें।",
  "Pull down to sync.":"सिंक करने के लिए नीचे खींचें।",
  "Show more":"और दिखाएँ","Fill logins in other apps":"दूसरे ऐप्स में लॉगिन भरें","One more step for Chrome":"Chrome के लिए एक और चरण",
  "Choose Notiq as the phone's autofill service. Android asks you to confirm.":"फ़ोन की ऑटोफ़िल सेवा में Notiq चुनें और अनुमति दें।",
  "In Chrome's settings choose “Autofill using another service”, then let Chrome restart.":"Chrome सेटिंग्स में “Autofill using another service” चुनें और Chrome फिर से खोलें।",
  "This phone freezes apps in the background. Turn on “Autostart” and set Battery saver to “No restrictions”.":"बैकग्राउंड में ऐप चलाने के लिए “Autostart” चालू करें और Battery saver में “No restrictions” चुनें।",
  "Skip typing the master password each time. Enter it once more to turn this on.":"हर बार मास्टर पासवर्ड डालने से बचें। इसे चालू करने के लिए एक बार फिर पासवर्ड डालें।",
  "Fill logins in apps and websites. Android asks you to confirm each of these once.":"ऐप्स और वेबसाइट में लॉगिन भरें। Android हर चरण की अनुमति एक बार माँगेगा।",
  "As the phone's autofill service.":"फ़ोन की ऑटोफ़िल सेवा के रूप में।",
  "Pick “Autofill using another service”, then restart Chrome.":"“Autofill using another service” चुनकर Chrome फिर खोलें।",
  "The vault is locked.":"वॉल्ट लॉक है।","Something went wrong.":"कुछ गड़बड़ हो गई।",
  "Choose the Google account that Notiq on your PC uses. This phone only reads Notiq's own hidden folder and never changes it.":"वही Google खाता चुनें जो आप कंप्यूटर पर Notiq में इस्तेमाल करते हैं। फ़ोन सिर्फ़ Notiq का निजी फ़ोल्डर पढ़ता है।",
  "It is the password you unlock the vault with on your PC. It never leaves this phone.":"वही पासवर्ड डालें जिससे कंप्यूटर पर वॉल्ट खुलता है। यह फ़ोन से बाहर नहीं जाता।",
  "Vault":"वॉल्ट","Recent":"हाल के","Codes":"कोड","Settings":"सेटिंग्स","Lock":"लॉक करें","Unlock":"खोलें",
  "Search the vault":"वॉल्ट में खोजें","Clear search":"खोज हटाएँ","Password":"पासवर्ड","Username":"उपयोगकर्ता नाम",
  "Master password":"मास्टर पासवर्ड","Unlock with fingerprint":"फ़िंगरप्रिंट से खोलें","Your vault is locked. It opens without a network.":"वॉल्ट लॉक है। आप इसे ऑफ़लाइन भी खोल सकते हैं।",
  "Connect Google Drive":"Google Drive जोड़ें","Download vault":"वॉल्ट डाउनलोड करें","Use another account":"दूसरा खाता चुनें",
  "1 of 4 · Connect Google Drive":"चरण 1/4 · Google Drive जोड़ें","2 of 4 · Download vault":"चरण 2/4 · वॉल्ट डाउनलोड करें",
  "3 of 4 · Fingerprint":"चरण 3/4 · फ़िंगरप्रिंट","4 of 4 · Autofill":"चरण 4/4 · ऑटोफ़िल",
  "Your vault, on your phone":"आपका वॉल्ट, आपके फ़ोन पर","Unlock your vault":"अपना वॉल्ट खोलें",
  "Enter the master password you use on your PC.":"कंप्यूटर पर इस्तेमाल किया गया मास्टर पासवर्ड डालें।",
  "Fill logins, copy passwords and read 2-step codes from the vault you made on your PC.":"कंप्यूटर पर बने वॉल्ट से लॉगिन भरें, पासवर्ड कॉपी करें और दो चरण वाले कोड देखें।",
  "Encrypted on this phone":"इस फ़ोन पर एन्क्रिप्टेड","View and fill only. It never changes your vault.":"सिर्फ़ देखने और भरने के लिए। आपका वॉल्ट नहीं बदलता।",
  "Turn on autofill":"ऑटोफ़िल चालू करें","Turn on":"चालू करें","Set up later":"बाद में सेट करें","Not now":"अभी नहीं",
  "Choose Notiq on Android":"Android पर Notiq चुनें","Allow it in Chrome":"Chrome में अनुमति दें","Open Chrome settings":"Chrome सेटिंग्स खोलें",
  "Unlock with your fingerprint":"फ़िंगरप्रिंट से खोलें","Keep autofill ready":"ऑटोफ़िल तैयार रखें","Open app settings":"ऐप सेटिंग्स खोलें",
  "Autofill":"ऑटोफ़िल","Autofill in other apps":"दूसरे ऐप्स में ऑटोफ़िल","Test autofill":"ऑटोफ़िल जाँचें","Tools":"टूल",
  "Password generator":"पासवर्ड जनरेटर","Length":"लंबाई","Generate password":"पासवर्ड बनाएँ","Copy password":"पासवर्ड कॉपी करें",
  "Temporary only. Save it on your PC before using it.":"यह अस्थायी है। इस्तेमाल से पहले कंप्यूटर पर सेव करें।",
  "Check vault health":"वॉल्ट की जाँच करें","Logins":"लॉगिन","Without a saved code":"बिना सेव किए कोड के",
  "Passwords under 12 characters":"12 अक्षरों से छोटे पासवर्ड","Logins sharing passwords":"एक जैसे पासवर्ड वाले लॉगिन",
  "Sync":"सिंक","Security":"सुरक्षा","Lock after no touch":"निष्क्रिय होने पर लॉक करें","Lock when you leave the app":"ऐप छोड़ते ही लॉक करें",
  "Fingerprint unlock":"फ़िंगरप्रिंट से खोलें","Verify secret fields":"गुप्त जानकारी का सत्यापन","Hide revealed values after":"दिखाई गई जानकारी छिपाएँ",
  "Master password to turn verification off":"सत्यापन बंद करने के लिए मास्टर पासवर्ड","Turn off verification":"सत्यापन बंद करें",
  "Ask for fingerprint before showing or copying hidden fields. Excludes codes and Android autofill.":"छिपी जानकारी देखने या कॉपी करने से पहले फ़िंगरप्रिंट माँगें। कोड और Android ऑटोफ़िल पर लागू नहीं।",
  "Clear a copied value after":"क्लिपबोर्ड साफ़ करें","Appearance":"दिखावट","Site icons":"साइट आइकन","Theme":"थीम","Phone":"फ़ोन","Light":"हल्का","Dark":"गहरा",
  "This phone":"यह फ़ोन","Copy of the vault":"वॉल्ट की कॉपी","About":"परिचय","What's new":"नया क्या है",
  "Recently used":"हाल में इस्तेमाल किए","Favourites":"पसंदीदा","All items":"सभी आइटम","All":"सभी","Nothing matches.":"कोई नतीजा नहीं।",
  "2-step code":"दो चरण वाला कोड","Copy code":"कोड कॉपी करें","Retry":"फिर कोशिश करें","Unavailable":"उपलब्ध नहीं",
  "Copy now":"अभी कॉपी करें","Copy next code":"अगला कोड कॉपी करें","This code expires soon. Wait for the next one?":"कोड जल्द बदल जाएगा। अगले कोड का इंतज़ार करें?",
  "Waiting for the next code…":"अगले कोड का इंतज़ार है…","Open website":"वेबसाइट खोलें","Release to sync":"सिंक करने के लिए छोड़ें",
  "Offline":"ऑफ़लाइन","Sync failed":"सिंक नहीं हुआ","Sign in again":"फिर साइन इन करें","Refresh now":"अभी सिंक करें","Cancel":"रद्द करें","Continue":"जारी रखें",
  "Open":"खोलें","Disconnect Google Drive":"Google Drive हटाएँ","Disconnect":"हटाएँ","Storage":"स्टोरेज","Back":"वापस",
  "Android enabled":"Android चालू","Android disabled":"Android बंद","Chrome needs setup":"Chrome सेट करें","No Chrome warning":"Chrome की कोई चेतावनी नहीं",
  "Yes, done":"हाँ, हो गया","Did you enable Autostart and remove battery restrictions?":"क्या आपने ऑटोस्टार्ट चालू करके बैटरी के प्रतिबंध हटा दिए हैं?"
};
const tr = text => document.documentElement.lang === "hi" ? hindi[text] || text : text;
function initLanguage() {
  const lang = kept("hindi") ? "hi" : "en";
  document.documentElement.lang = lang;
  $("language").value = lang;
  $("language").onchange = () => {
    keep("hindi", $("language").value === "hi");
    location.reload();
  };
  if (lang === "en") return;
  for (const el of document.querySelectorAll("body *:not(script)")) {
    for (const node of el.childNodes) {
      if (node.nodeType === 3 && node.textContent.trim()) node.textContent = tr(node.textContent.trim());
    }
    for (const attr of ["aria-label", "placeholder"]) if (el.hasAttribute(attr)) el.setAttribute(attr, tr(el.getAttribute(attr)));
  }
}
