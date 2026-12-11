import 'dart:convert';

import 'package:flutter/foundation.dart';

import '../models/language_option.dart';
import 'preferences_service.dart';
import 'staff_access_service.dart';
import 'user_service.dart';

/// Global app state (language + bottom navigation) backed by SharedPreferences.
class AppState extends ChangeNotifier {
  static const supportedRoles = {'admin', 'staff', 'student'};

  static const _languageKey = 'selected_language';
  static const _loggedInKey = 'user_logged_in';
  static const _authUserIdKey = 'auth_user_id';
  static const _authEmailKey = 'auth_user_email';
  static const _authRoleKey = 'auth_user_role';
  static const _authTokenKey = 'auth_user_token';
  static const _mustChangePasswordKey = 'must_change_password';

  LanguageOption? _selectedLanguage;
  int _bottomNavIndex = 0;
  bool _isLoggedIn = false;
  bool _isInitialized = false;
  bool _mustChangePassword = false;
  String? _currentUserId;
  String? _currentUserEmail;
  String? _currentUserRole;
  String? _currentAuthToken;
  Set<String>? _staffAccessGroups;
  final UserService _userService;

  static Set<String>? cachedStaffAccessGroups;
  static String? cachedUserRole;

  late final Future<void> initialization;

  AppState({UserService? userService})
    : _userService = userService ?? UserService() {
    initialization = _loadInitialState();
  }

  LanguageOption? get selectedLanguage => _selectedLanguage;

  int get bottomNavIndex => _bottomNavIndex;

  bool get isLoggedIn => _isLoggedIn;
  bool get mustChangePassword => _mustChangePassword;

  String? get currentUserId => _currentUserId;
  String? get currentUserEmail => _currentUserEmail;
  String? get currentUserRole => _currentUserRole;
  String? get currentAuthToken => _currentAuthToken;
  Set<String>? get staffAccessGroups => _staffAccessGroups;

  bool get isInitialized => _isInitialized;

  bool get hasSelectedLanguage => _selectedLanguage != null;

  static String? normalizeSupportedRole(String? role) {
    final normalized = role?.trim().toLowerCase();
    return supportedRoles.contains(normalized) ? normalized : null;
  }

  Future<void> _loadInitialState() async {
    try {
      // Add timeout protection to prevent splash screen from hanging indefinitely
      // if SharedPreferences or any other startup operation is slow
      await Future.wait([
            PreferencesService.getString(_languageKey),
            PreferencesService.getBool(_loggedInKey),
            PreferencesService.getString(_authUserIdKey),
            PreferencesService.getString(_authEmailKey),
            PreferencesService.getString(_authRoleKey),
            PreferencesService.getString(_authTokenKey),
            PreferencesService.getBool(_mustChangePasswordKey),
          ])
          .timeout(
            const Duration(seconds: 5),
            onTimeout: () {
              // If loading takes too long, proceed with defaults
              debugPrint(
                'WARNING: AppState initialization timeout after 5 seconds. Using default values.',
              );
              return <dynamic>[null, null, null, null, null, null, null];
            },
          )
          .then((results) async {
            if (results.isEmpty || results.length < 7) return;
            final savedLanguageCode = results[0] as String?;
            final savedLoggedInState = results[1] as bool?;
            final savedUserId = results[2] as String?;
            final savedEmail = results[3] as String?;
            final savedRole = results[4] as String?;
            final savedToken = results[5] as String?;
            final savedMustChangePassword = results[6] as bool? ?? false;

            final normalizedRole = savedRole?.trim().toLowerCase();
            final hasValidToken =
                (savedToken?.trim().isNotEmpty ?? false) &&
                !_isTokenExpired(savedToken);
            final hasRestorableSession =
                savedLoggedInState == true &&
                (savedUserId?.trim().isNotEmpty ?? false) &&
                supportedRoles.contains(normalizedRole) &&
                hasValidToken;

            _selectedLanguage = LanguageOptionX.fromCode(savedLanguageCode);
            _isLoggedIn = hasRestorableSession;
            _currentUserId = hasRestorableSession ? savedUserId : null;
            _currentUserEmail = hasRestorableSession ? savedEmail : null;
            _currentUserRole = hasRestorableSession ? normalizedRole : null;
            _currentAuthToken = hasRestorableSession ? savedToken : null;
            _mustChangePassword =
                hasRestorableSession && savedMustChangePassword;
            cachedUserRole = _currentUserRole;

            if (savedLoggedInState == true && !hasRestorableSession) {
              await Future.wait([
                PreferencesService.setBool(_loggedInKey, false),
                PreferencesService.setString(_authUserIdKey, ''),
                PreferencesService.setString(_authEmailKey, ''),
                PreferencesService.setString(_authRoleKey, ''),
                PreferencesService.setString(_authTokenKey, ''),
                PreferencesService.setBool(_mustChangePasswordKey, false),
              ]);
            }
          });
      if (_isLoggedIn) {
        try {
          final authorization = await _userService.checkEmailAuthorization(
            email: _currentUserEmail ?? '',
            appToken: _currentAuthToken,
          );
          final role = normalizeSupportedRole(
            authorization['role']?.toString(),
          );
          final token = authorization['token']?.toString().trim();
          if (authorization['authorized'] != true ||
              role == null ||
              token == null ||
              token.isEmpty) {
            throw StateError('Restored session is no longer authorized.');
          }

          _currentUserRole = role;
          _currentAuthToken = token;
          _mustChangePassword = authorization['mustChangePassword'] == true;
          cachedUserRole = role;
          await Future.wait([
            PreferencesService.setString(_authRoleKey, role),
            PreferencesService.setString(_authTokenKey, token),
            PreferencesService.setBool(
              _mustChangePasswordKey,
              _mustChangePassword,
            ),
          ]);
        } catch (_) {
          if (!_mustChangePassword) {
            await logout();
          }
        }
      }

      if ((_currentUserRole ?? '').toLowerCase() == 'staff' &&
          (_currentAuthToken ?? '').isNotEmpty &&
          !_mustChangePassword) {
        try {
          final access = await StaffAccessService().getMine();
          _staffAccessGroups = access.accessGroups.toSet();
          cachedStaffAccessGroups = _staffAccessGroups;
        } catch (_) {
          _staffAccessGroups = null;
          cachedStaffAccessGroups = null;
        }
      }
    } catch (e, stackTrace) {
      debugPrint('ERROR: Failed to load initial app state: $e\n$stackTrace');
      // Do NOT crash on startup error. Proceed with default values.
      _isLoggedIn = false;
      _mustChangePassword = false;
      _selectedLanguage = null;
    } finally {
      _isInitialized = true;
      notifyListeners();
    }
  }

  Future<void> setLanguage(LanguageOption language) async {
    _selectedLanguage = language;
    await PreferencesService.setString(_languageKey, language.code);
    notifyListeners();
  }

  static bool _isTokenExpired(String? token) {
    if (token == null || token.trim().isEmpty) return true;
    final parts = token.trim().split('.');
    if (parts.length != 3) return false;
    try {
      final normalized = base64Url.normalize(parts[1]);
      final payload = jsonDecode(utf8.decode(base64Url.decode(normalized)));
      if (payload is Map && payload['exp'] is num) {
        final expMs = (payload['exp'] as num).toInt() * 1000;
        return DateTime.now().millisecondsSinceEpoch >= expMs;
      }
    } catch (_) {
      return false;
    }
    return false;
  }

  Future<void> setLoggedIn(bool value) async {
    if (_isLoggedIn == value) return;
    _isLoggedIn = value;
    await PreferencesService.setBool(_loggedInKey, value);
    notifyListeners();
  }

  Future<void> logout() async {
    _isLoggedIn = false;
    _currentUserId = null;
    _currentUserEmail = null;
    _currentUserRole = null;
    _currentAuthToken = null;
    _mustChangePassword = false;
    _staffAccessGroups = null;
    cachedStaffAccessGroups = null;
    cachedUserRole = null;
    await Future.wait([
      PreferencesService.setBool(_loggedInKey, false),
      PreferencesService.setString(_authUserIdKey, ''),
      PreferencesService.setString(_authEmailKey, ''),
      PreferencesService.setString(_authRoleKey, ''),
      PreferencesService.setString(_authTokenKey, ''),
      PreferencesService.setBool(_mustChangePasswordKey, false),
    ]);
    setBottomNavIndex(0);
    notifyListeners();
  }

  Future<void> setAuthenticatedUser({
    required String userId,
    required String email,
    required String role,
    String? token,
    bool mustChangePassword = false,
  }) async {
    final normalizedRole = normalizeSupportedRole(role);
    if (normalizedRole == null) {
      throw ArgumentError.value(role, 'role', 'Unsupported user role.');
    }

    _currentUserId = userId;
    _currentUserEmail = email;
    _currentUserRole = normalizedRole;
    _currentAuthToken = token;
    _mustChangePassword = mustChangePassword;
    cachedUserRole = normalizedRole;
    await PreferencesService.setString(_authUserIdKey, userId);
    await PreferencesService.setString(_authEmailKey, email);
    await PreferencesService.setString(_authRoleKey, normalizedRole);
    await PreferencesService.setString(_authTokenKey, token ?? '');
    await PreferencesService.setBool(
      _mustChangePasswordKey,
      mustChangePassword,
    );
    await setLoggedIn(true);
    if (normalizedRole == 'staff' &&
        (token ?? '').isNotEmpty &&
        !mustChangePassword) {
      try {
        final access = await StaffAccessService().getMine();
        _staffAccessGroups = access.accessGroups.toSet();
        cachedStaffAccessGroups = _staffAccessGroups;
      } catch (_) {
        _staffAccessGroups = null;
        cachedStaffAccessGroups = null;
      }
    } else if (mustChangePassword) {
      _staffAccessGroups = null;
      cachedStaffAccessGroups = null;
    }
    notifyListeners();
  }

  static bool staffCanAccess(String group) {
    if ((cachedUserRole ?? '').toLowerCase() != 'staff' ||
        cachedStaffAccessGroups == null) {
      return true;
    }
    return cachedStaffAccessGroups!.contains(group);
  }

  void setBottomNavIndex(int index) {
    if (_bottomNavIndex == index) return;
    _bottomNavIndex = index;
    notifyListeners();
  }
}
