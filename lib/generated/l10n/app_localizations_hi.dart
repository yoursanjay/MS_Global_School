// ignore: unused_import
import 'package:intl/intl.dart' as intl;
import 'app_localizations.dart';

// ignore_for_file: type=lint

/// The translations for Hindi (`hi`).
class AppLocalizationsHi extends AppLocalizations {
  AppLocalizationsHi([String locale = 'hi']) : super(locale);

  @override
  String get selectPreferredLanguage => 'अपनी पसंदीदा भाषा चुनें';

  @override
  String get schoolPoster => 'स्कूल पोस्टर';

  @override
  String get continueText => 'जारी रखें';

  @override
  String get cancel => 'रद्द करें';

  @override
  String get delete => 'हटाएं';

  @override
  String get yes => 'हाँ';

  @override
  String get no => 'नहीं';

  @override
  String changeLanguageTo(Object language) {
    return 'भाषा $language में बदलें?';
  }

  @override
  String get ok => 'ठीक है';

  @override
  String get retry => 'पुनः प्रयास करें';

  @override
  String get loading => 'लोड हो रहा है...';

  @override
  String get noDataAvailable => 'कोई डेटा उपलब्ध नहीं है';

  @override
  String get noNewsAvailable => 'कोई समाचार उपलब्ध नहीं है';

  @override
  String get somethingWentWrong => 'कुछ गलत हो गया';

  @override
  String get pleaseTryAgain => 'कृपया पुनः प्रयास करें';

  @override
  String get requiredField => 'यह फ़ील्ड आवश्यक है';

  @override
  String get invalidEmail => 'अमान्य ईमेल';

  @override
  String get passwordRequired => 'पासवर्ड आवश्यक है';

  @override
  String get areYouSure => 'क्या आप सुनिश्चित हैं?';

  @override
  String get deleteQuestion => 'क्या आप इसे हटाना चाहते हैं?';

  @override
  String get home => 'होम';

  @override
  String get school => 'स्कूल';

  @override
  String get dashboard => 'एक्सप्लोर';

  @override
  String get support => 'सहायता';

  @override
  String get login => 'लॉग इन';

  @override
  String get logout => 'लॉग आउट';

  @override
  String get user => 'उपयोगकर्ता';

  @override
  String get help => 'मदद';

  @override
  String get quickMenu => 'त्वरित मेनू';

  @override
  String get username => 'उपयोगकर्ता नाम';

  @override
  String marks(Object marks) {
    return 'अंक: $marks';
  }

  @override
  String get schoolName => 'स्कूल का नाम';

  @override
  String get usernameOrEmail => 'उपयोगकर्ता नाम या ईमेल';

  @override
  String get password => 'पासवर्ड';

  @override
  String get forgotPassword => 'पासवर्ड भूल गए?';

  @override
  String get signingIn => 'साइन इन हो रहा है...';

  @override
  String get signIn => 'साइन इन';

  @override
  String get register => 'पंजीकरण करें';

  @override
  String get accountRegisterPrompt => 'खाता नहीं है? पंजीकरण करें';

  @override
  String get registrationInfo =>
      'पंजीकरण की जानकारी के लिए अपने स्कूल से संपर्क करें';

  @override
  String get invalidUserRole => 'अमान्य उपयोगकर्ता भूमिका';

  @override
  String get invalidCredentials => 'अमान्य उपयोगकर्ता नाम या पासवर्ड';

  @override
  String get connectionError =>
      'कनेक्शन त्रुटि। कृपया अपना इंटरनेट जांचें और पुनः प्रयास करें।';

  @override
  String get updateUserProfile => 'उपयोगकर्ता प्रोफ़ाइल\nअपडेट करें';

  @override
  String get changePassword => 'पासवर्ड\nबदलें';

  @override
  String welcome(Object name) {
    return 'स्वागत है $name';
  }

  @override
  String get quickAccess => 'त्वरित पहुँच';

  @override
  String get quickAccessDescription =>
      'अक्सर उपयोग की जाने वाली सुविधाओं तक तुरंत पहुँचें';

  @override
  String get messages => 'संदेश';

  @override
  String get calendar => 'कैलेंडर';

  @override
  String get dashboardSummary => 'डैशबोर्ड सारांश';

  @override
  String get writeMessage => 'संदेश लिखें';

  @override
  String get pta => 'अभिभावक शिक्षक संघ';

  @override
  String get groupsClassBus => 'समूह/कक्षा बस';

  @override
  String get checkApprove => 'जांच और अनुमोदन';

  @override
  String get trackUniRoute => 'UNI मार्ग 42 ट्रैक करें';

  @override
  String get track57 => '57 ट्रैक करें';

  @override
  String get track => 'ट्रैक करें';

  @override
  String get knowYourSchool => 'अपने स्कूल को जानें';

  @override
  String get website => 'वेबसाइट';

  @override
  String get schoolHandbook => 'स्कूल पुस्तिका';

  @override
  String get eventsCalendar => 'कार्यक्रम कैलेंडर';

  @override
  String get schoolResources => 'स्कूल संसाधन';

  @override
  String get newsletter => 'समाचार पत्रिका';

  @override
  String get announcement => 'घोषणा';

  @override
  String get demography => 'जनसांख्यिकी';

  @override
  String get facebook => 'Facebook';

  @override
  String get youtube => 'YouTube';

  @override
  String get whatsapp => 'WhatsApp';

  @override
  String get instagram => 'Instagram';

  @override
  String get library => 'पुस्तकालय';

  @override
  String get otherMenu => 'अन्य\nमेनू';

  @override
  String get listStudents => 'छात्रों की\nसूची';

  @override
  String get listTeachers => 'शिक्षकों की\nसूची';

  @override
  String get listClasses => 'कक्षाओं की\nसूची';

  @override
  String get listOtherGroups => 'अन्य समूहों की\nसूची';

  @override
  String get write => 'लिखें';

  @override
  String get schoolNews => 'स्कूल\nसमाचार';

  @override
  String get medicalEventList => 'चिकित्सा कार्यक्रम\nसूची';

  @override
  String get trackBusGps => 'बस GPS\nट्रैक करें';

  @override
  String get employeeAttendance => 'कर्मचारी\nउपस्थिति';

  @override
  String get employeeLeaveApproval => 'कर्मचारी अवकाश\nअनुमोदन';

  @override
  String get oneOnOne => 'व्यक्तिगत\nबैठक';

  @override
  String get schoolNameValue => 'M.S Global School';
}
