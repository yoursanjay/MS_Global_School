import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../services/app_state.dart';
import '../../services/user_service.dart';

class MandatoryPasswordChangeScreen extends StatefulWidget {
  const MandatoryPasswordChangeScreen({
    super.key,
    required this.onPasswordChanged,
    this.userService,
  });

  final VoidCallback onPasswordChanged;
  final UserService? userService;

  @override
  State<MandatoryPasswordChangeScreen> createState() =>
      _MandatoryPasswordChangeScreenState();
}

class _MandatoryPasswordChangeScreenState
    extends State<MandatoryPasswordChangeScreen> {
  final _currentPasswordController = TextEditingController();
  final _newPasswordController = TextEditingController();
  final _confirmPasswordController = TextEditingController();
  bool _isSubmitting = false;
  String? _errorMessage;

  @override
  void dispose() {
    _currentPasswordController.dispose();
    _newPasswordController.dispose();
    _confirmPasswordController.dispose();
    super.dispose();
  }

  String? _validateFields() {
    final currentPassword = _currentPasswordController.text;
    final newPassword = _newPasswordController.text;
    if (currentPassword.isEmpty) return 'Enter your current password.';
    if (newPassword.length < 8 || newPassword.length > 128) {
      return 'Your new password must be between 8 and 128 characters.';
    }
    if (newPassword != _confirmPasswordController.text) {
      return 'The new passwords do not match.';
    }
    return null;
  }

  Future<
    ({
      String userId,
      String email,
      String role,
      String token,
      bool mustChangePassword,
    })
  >
  _authenticateWithPassword(
    UserService service,
    AppState appState,
    String password,
  ) async {
    final savedEmail = (appState.currentUserEmail ?? '').trim();
    final userId = (appState.currentUserId ?? '').trim();
    final identifier = savedEmail.isNotEmpty ? savedEmail : userId;
    if (identifier.isEmpty) {
      throw StateError('The signed-in account is unavailable.');
    }

    final user = await service.login(
      identifier: identifier,
      password: password,
    );
    final email = user.email.trim().isNotEmpty ? user.email.trim() : savedEmail;
    if (email.isEmpty) {
      throw StateError('The signed-in account is unavailable.');
    }

    final authorization = await service.checkEmailAuthorization(
      email: email,
      appToken: user.token,
    );
    final role = AppState.normalizeSupportedRole(
      authorization['role']?.toString() ?? user.role,
    );
    final token = authorization['token']?.toString().trim();
    final savedRole = AppState.normalizeSupportedRole(appState.currentUserRole);
    if (authorization['authorized'] != true ||
        role == null ||
        (savedRole != null && role != savedRole) ||
        token == null ||
        token.isEmpty) {
      throw StateError('The signed-in account could not be verified.');
    }

    return (
      userId: user.userId.isNotEmpty ? user.userId : userId,
      email: email,
      role: role,
      token: token,
      mustChangePassword: authorization.containsKey('mustChangePassword')
          ? authorization['mustChangePassword'] == true
          : user.mustChangePassword,
    );
  }

  Future<void> _saveSession(
    AppState appState,
    ({
      String userId,
      String email,
      String role,
      String token,
      bool mustChangePassword,
    })
    session,
  ) {
    return appState.setAuthenticatedUser(
      userId: session.userId,
      email: session.email,
      role: session.role,
      token: session.token,
      mustChangePassword: session.mustChangePassword,
    );
  }

  Future<void> _submit() async {
    if (_isSubmitting) return;
    final validationError = _validateFields();
    if (validationError != null) {
      setState(() => _errorMessage = validationError);
      return;
    }

    setState(() {
      _isSubmitting = true;
      _errorMessage = null;
    });

    final appState = context.read<AppState>();
    final service = widget.userService ?? UserService();
    final enteredCurrentPassword = _currentPasswordController.text;
    final newPassword = _newPasswordController.text;

    try {
      late final ({
        String userId,
        String email,
        String role,
        String token,
        bool mustChangePassword,
      })
      session;
      var currentPasswordForUpdate = enteredCurrentPassword;
      try {
        session = await _authenticateWithPassword(
          service,
          appState,
          enteredCurrentPassword,
        );
      } catch (_) {
        // Recover if the previous password update committed but session
        // refresh failed before the mandatory screen could close.
        session = await _authenticateWithPassword(
          service,
          appState,
          newPassword,
        );
        currentPasswordForUpdate = newPassword;
      }

      if (!session.mustChangePassword) {
        await _saveSession(appState, session);
        widget.onPasswordChanged();
        return;
      }

      await _saveSession(appState, session);
      final updated = await service.updateUser(
        session.userId,
        currentPassword: currentPasswordForUpdate,
        password: newPassword,
      );
      if (updated.mustChangePassword) {
        throw StateError('The password requirement is still active.');
      }

      final refreshedSession = await _authenticateWithPassword(
        service,
        appState,
        newPassword,
      );
      if (refreshedSession.mustChangePassword) {
        throw StateError('The password requirement is still active.');
      }
      await _saveSession(appState, refreshedSession);
      widget.onPasswordChanged();
    } catch (_) {
      if (mounted) {
        setState(() {
          _errorMessage =
              'Unable to change your password. Verify your current password and try again.';
        });
      }
    } finally {
      if (mounted) setState(() => _isSubmitting = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        automaticallyImplyLeading: false,
        title: const Text('Change password to continue'),
      ),
      body: SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(20),
          child: Center(
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 480),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  const Text(
                    'Your administrator requires a password change before you can continue.',
                  ),
                  const SizedBox(height: 24),
                  TextField(
                    key: const ValueKey('required-current-password'),
                    controller: _currentPasswordController,
                    obscureText: true,
                    autofillHints: const [AutofillHints.password],
                    decoration: const InputDecoration(
                      labelText: 'Current password',
                    ),
                  ),
                  const SizedBox(height: 16),
                  TextField(
                    key: const ValueKey('required-new-password'),
                    controller: _newPasswordController,
                    obscureText: true,
                    autofillHints: const [AutofillHints.newPassword],
                    decoration: const InputDecoration(
                      labelText: 'New password',
                      helperText: 'Use 8 to 128 characters.',
                    ),
                  ),
                  const SizedBox(height: 16),
                  TextField(
                    key: const ValueKey('required-confirm-password'),
                    controller: _confirmPasswordController,
                    obscureText: true,
                    autofillHints: const [AutofillHints.newPassword],
                    decoration: const InputDecoration(
                      labelText: 'Confirm new password',
                    ),
                  ),
                  if (_errorMessage != null) ...[
                    const SizedBox(height: 16),
                    Text(
                      _errorMessage!,
                      key: const ValueKey('required-password-error'),
                      style: TextStyle(
                        color: Theme.of(context).colorScheme.error,
                      ),
                    ),
                  ],
                  const SizedBox(height: 24),
                  FilledButton(
                    key: const ValueKey('required-password-submit'),
                    onPressed: _isSubmitting ? null : _submit,
                    child: Text(
                      _isSubmitting ? 'Updating…' : 'Update password',
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
