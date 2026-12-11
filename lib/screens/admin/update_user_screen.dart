// ignore_for_file: use_build_context_synchronously

import 'package:flutter/material.dart';

import '../../theme/app_colors.dart';
import '../../services/user_service.dart';
import '../../models/user.dart';

class UpdateUserScreen extends StatefulWidget {
  final String userId;
  final UserService? userService;

  const UpdateUserScreen({super.key, required this.userId, this.userService});

  @override
  State<UpdateUserScreen> createState() => _UpdateUserScreenState();
}

class _UpdateUserScreenState extends State<UpdateUserScreen> {
  late final UserService _userService;
  User? _user;
  bool _isLoading = false;
  bool _isSaving = false;
  bool _isDeleting = false;
  bool _isUpdatingPasswordRequirement = false;
  bool _mustChangePassword = false;
  bool _isSuperAdmin = false;
  bool _canRead = true;
  bool _canWrite = true;
  bool _canCreate = true;
  bool _canUpdate = true;
  bool _canDelete = false;

  final TextEditingController _emailController = TextEditingController();
  final TextEditingController _passwordController = TextEditingController();

  @override
  void initState() {
    super.initState();
    _userService = widget.userService ?? UserService();
    _loadUser();
  }

  Future<void> _loadUser() async {
    setState(() => _isLoading = true);
    try {
      final u = await _userService.getUserById(widget.userId);
      setState(() {
        _user = u;
        _mustChangePassword = u.mustChangePassword;
        _emailController.text = u.email;
        _isSuperAdmin = u.role.toLowerCase() == 'superadmin';
      });
    } catch (e) {
      if (mounted) {
        _showError('Unable to load user: ${e.toString()}');
      }
    } finally {
      setState(() => _isLoading = false);
    }
  }

  void _showError(String msg) {
    showDialog(
      context: context,
      builder: (BuildContext dialogContext) => AlertDialog(
        title: const Text('Oops...'),
        content: Text(msg),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(),
            child: const Text('OK'),
          ),
        ],
      ),
    );
  }

  void _showSuccess() {
    showDialog(
      context: context,
      builder: (BuildContext dialogContext) => AlertDialog(
        title: const Text('Success!'),
        content: const Text('User updated successfully.'),
        actions: [
          TextButton(
            onPressed: () {
              Navigator.of(dialogContext).pop();
              Navigator.pop(context, true);
            },
            child: const Text('OK'),
          ),
        ],
      ),
    );
  }

  Future<void> _save() async {
    final email = _emailController.text.trim();
    final password = _passwordController.text;

    final emailRegex = RegExp(r'^[^\s@]+@[^\s@]+\.[^\s@]+$');
    if (email.isEmpty || !emailRegex.hasMatch(email)) {
      _showError('Please enter a valid email address.');
      return;
    }

    setState(() => _isSaving = true);
    final currentRole = (_user?.role ?? '').toLowerCase();
    final isAdminAccount =
        currentRole == 'admin' || currentRole == 'superadmin';
    try {
      await _userService.updateUser(
        widget.userId,
        email: email,
        password: password.isEmpty ? null : password,
        role: isAdminAccount ? (_isSuperAdmin ? 'superadmin' : 'admin') : null,
      );
      if (!mounted) return;
      _showSuccess();
    } catch (e) {
      if (mounted) _showError('Something went wrong! ${e.toString()}');
    } finally {
      setState(() => _isSaving = false);
    }
  }

  Future<void> _setPasswordChangeRequired(bool value) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('Confirm password requirement'),
        content: Text(
          value
              ? 'This user will need to change their password before continuing. Continue?'
              : 'This user will no longer be required to change their password. Continue?',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(false),
            child: const Text('Cancel'),
          ),
          TextButton(
            onPressed: () => Navigator.of(dialogContext).pop(true),
            child: const Text('Confirm'),
          ),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;

    setState(() => _isUpdatingPasswordRequirement = true);
    try {
      final updated = await _userService.setPasswordChangeRequired(
        widget.userId,
        mustChangePassword: value,
      );
      if (!mounted) return;
      setState(() => _mustChangePassword = updated.mustChangePassword);
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            updated.mustChangePassword
                ? 'Password change required at next sign-in.'
                : 'Password change requirement removed.',
          ),
        ),
      );
    } catch (error) {
      if (mounted) {
        _showError(
          'Unable to update password requirement: ${error.toString()}',
        );
      }
    } finally {
      if (mounted) setState(() => _isUpdatingPasswordRequirement = false);
    }
  }

  @override
  void dispose() {
    _emailController.dispose();
    _passwordController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        backgroundColor: AppColors.topBar,
        title: const Text('Update User'),
      ),
      body: _isLoading
          ? const Center(child: CircularProgressIndicator())
          : SingleChildScrollView(
              padding: const EdgeInsets.all(16.0),
              child: Center(
                child: ConstrainedBox(
                  constraints: const BoxConstraints(maxWidth: 520),
                  child: Card(
                    elevation: 2,
                    color: Colors.white,
                    shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(16),
                    ),
                    child: Padding(
                      padding: const EdgeInsets.all(20.0),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          Text(
                            'Account Details',
                            style: TextStyle(
                              fontSize: 18,
                              fontWeight: FontWeight.w700,
                              color: AppColors.topBar,
                            ),
                          ),
                          const SizedBox(height: 16),
                          TextField(
                            controller: TextEditingController(
                              text: _user?.userId ?? '',
                            ),
                            readOnly: true,
                            decoration: InputDecoration(
                              labelText: 'User ID',
                              prefixIcon: const Icon(Icons.badge_outlined),
                              filled: true,
                              fillColor: Colors.grey.shade100,
                              border: OutlineInputBorder(
                                borderRadius: BorderRadius.circular(10),
                              ),
                            ),
                          ),
                          const SizedBox(height: 14),
                          TextField(
                            controller: _emailController,
                            keyboardType: TextInputType.emailAddress,
                            decoration: InputDecoration(
                              labelText: 'Email',
                              prefixIcon: const Icon(Icons.email_outlined),
                              border: OutlineInputBorder(
                                borderRadius: BorderRadius.circular(10),
                              ),
                            ),
                          ),
                          const SizedBox(height: 14),
                          TextField(
                            controller: _passwordController,
                            obscureText: true,
                            decoration: InputDecoration(
                              labelText:
                                  'Password (leave empty to keep existing)',
                              prefixIcon: const Icon(Icons.lock_outline),
                              border: OutlineInputBorder(
                                borderRadius: BorderRadius.circular(10),
                              ),
                            ),
                          ),
                          if (const {'student', 'staff'}.contains(
                            (_user?.role ?? '').toLowerCase(),
                          )) ...[
                            const SizedBox(height: 18),
                            SwitchListTile(
                              contentPadding: EdgeInsets.zero,
                              title: const Text('Force reset of Password'),
                              subtitle: const Text(
                                'Require a password change before the user can continue.',
                              ),
                              value: _mustChangePassword,
                              onChanged:
                                  (_isSaving ||
                                      _isDeleting ||
                                      _isUpdatingPasswordRequirement)
                                  ? null
                                  : _setPasswordChangeRequired,
                            ),
                          ],
                          if ((_user?.role ?? '').toLowerCase() == 'admin' ||
                              (_user?.role ?? '').toLowerCase() ==
                                  'superadmin') ...[
                            const SizedBox(height: 18),
                            Container(
                              padding: const EdgeInsets.all(14),
                              decoration: BoxDecoration(
                                color: Colors.grey.shade50,
                                borderRadius: BorderRadius.circular(12),
                                border: Border.all(color: Colors.grey.shade300),
                              ),
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Row(
                                    children: [
                                      Icon(
                                        Icons.admin_panel_settings_outlined,
                                        size: 18,
                                        color: AppColors.topBar,
                                      ),
                                      const SizedBox(width: 6),
                                      Text(
                                        'Admin Access',
                                        style: TextStyle(
                                          fontSize: 14,
                                          fontWeight: FontWeight.w700,
                                          color: AppColors.topBar,
                                        ),
                                      ),
                                    ],
                                  ),
                                  const SizedBox(height: 10),
                                  SegmentedButton<bool>(
                                    segments: const [
                                      ButtonSegment<bool>(
                                        value: true,
                                        label: Text('Super Admin'),
                                        icon: Icon(Icons.verified_user_outlined, size: 16),
                                      ),
                                      ButtonSegment<bool>(
                                        value: false,
                                        label: Text('Admin'),
                                        icon: Icon(Icons.manage_accounts_outlined, size: 16),
                                      ),
                                    ],
                                    selected: {_isSuperAdmin},
                                    onSelectionChanged: (selection) {
                                      setState(() {
                                        _isSuperAdmin = selection.first;
                                        if (_isSuperAdmin) {
                                          _canRead = true;
                                          _canWrite = true;
                                          _canCreate = true;
                                          _canUpdate = true;
                                          _canDelete = true;
                                        }
                                      });
                                    },
                                  ),
                                  const SizedBox(height: 10),
                                  Text(
                                    _isSuperAdmin
                                        ? 'Super Admin can create new admins and grant access to others.'
                                        : 'Permissions (Read / Write / CRUD)',
                                    style: TextStyle(
                                      fontSize: 12,
                                      color: Colors.grey.shade700,
                                    ),
                                  ),
                                  const SizedBox(height: 8),
                                  Wrap(
                                    spacing: 8,
                                    runSpacing: 6,
                                    children: [
                                      FilterChip(
                                        label: const Text('Read'),
                                        selected: _canRead,
                                        onSelected: _isSuperAdmin
                                            ? null
                                            : (v) => setState(() => _canRead = v),
                                      ),
                                      FilterChip(
                                        label: const Text('Write'),
                                        selected: _canWrite,
                                        onSelected: _isSuperAdmin
                                            ? null
                                            : (v) => setState(() => _canWrite = v),
                                      ),
                                      FilterChip(
                                        label: const Text('Create'),
                                        selected: _canCreate,
                                        onSelected: _isSuperAdmin
                                            ? null
                                            : (v) => setState(() => _canCreate = v),
                                      ),
                                      FilterChip(
                                        label: const Text('Update'),
                                        selected: _canUpdate,
                                        onSelected: _isSuperAdmin
                                            ? null
                                            : (v) => setState(() => _canUpdate = v),
                                      ),
                                      FilterChip(
                                        label: const Text('Delete'),
                                        selected: _canDelete,
                                        onSelected: _isSuperAdmin
                                            ? null
                                            : (v) => setState(() => _canDelete = v),
                                      ),
                                    ],
                                  ),
                                ],
                              ),
                            ),
                          ],
                          const SizedBox(height: 22),
                          Row(
                            children: [
                              Expanded(
                                child: ElevatedButton.icon(
                                  onPressed: _isSaving ? null : _save,
                                  icon: const Icon(Icons.save_outlined, size: 18),
                                  label: const Text('Save / Update'),
                                  style: ElevatedButton.styleFrom(
                                    backgroundColor: AppColors.topBar,
                                    foregroundColor: Colors.white,
                                    padding: const EdgeInsets.symmetric(
                                      vertical: 14,
                                    ),
                                    shape: RoundedRectangleBorder(
                                      borderRadius: BorderRadius.circular(10),
                                    ),
                                  ),
                                ),
                              ),
                              const SizedBox(width: 12),
                              Expanded(
                                child: OutlinedButton(
                                  onPressed: _isSaving
                                      ? null
                                      : () => Navigator.pop(context, false),
                                  style: OutlinedButton.styleFrom(
                                    padding: const EdgeInsets.symmetric(
                                      vertical: 14,
                                    ),
                                    shape: RoundedRectangleBorder(
                                      borderRadius: BorderRadius.circular(10),
                                    ),
                                  ),
                                  child: const Text('Cancel'),
                                ),
                              ),
                            ],
                          ),
                          const SizedBox(height: 14),
                          ElevatedButton.icon(
                            style: ElevatedButton.styleFrom(
                              backgroundColor: Colors.red.shade700,
                              foregroundColor: Colors.white,
                              padding: const EdgeInsets.symmetric(vertical: 14),
                              shape: RoundedRectangleBorder(
                                borderRadius: BorderRadius.circular(10),
                              ),
                            ),
                            icon: const Icon(Icons.delete_outline, size: 18),
                            label: const Text('Delete User'),
                      onPressed: (_isSaving || _isDeleting)
                          ? null
                          : () async {
                              // confirmation
                              final should = await showDialog<bool>(
                                context: context,
                                builder: (BuildContext dialogContext) =>
                                    AlertDialog(
                                      title: const Text(
                                        'Delete Login Credential?',
                                      ),
                                      content: Text(
                                        'This removes this user\'s M.S Global School login credential only. It does not delete a Firebase identity, student/staff profile, school records, uploaded files, or other related data. Confirm that related records may be retained before continuing.\n\nUser ID: ${_user?.userId ?? ''}\nEmail: ${_user?.email ?? ''}',
                                      ),
                                      actions: [
                                        TextButton(
                                          onPressed: () => Navigator.of(
                                            dialogContext,
                                          ).pop(false),
                                          child: const Text('Cancel'),
                                        ),
                                        TextButton(
                                          onPressed: () => Navigator.of(
                                            dialogContext,
                                          ).pop(true),
                                          child: const Text(
                                            'Delete',
                                            style: TextStyle(color: Colors.red),
                                          ),
                                        ),
                                      ],
                                    ),
                              );

                              final navigator = Navigator.of(context);
                              final messenger = ScaffoldMessenger.maybeOf(
                                context,
                              );

                              if (!mounted || should != true) return;

                              setState(() => _isDeleting = true);

                              try {
                                await _userService.deleteUser(widget.userId);
                                if (!mounted || messenger == null) return;
                                messenger.showSnackBar(
                                  const SnackBar(
                                    content: Text(
                                      'User login credential deleted',
                                    ),
                                  ),
                                );
                                if (navigator.canPop()) {
                                  navigator.pop(true);
                                }
                              } catch (e) {
                                if (mounted) {
                                  _showError(
                                    'Failed to delete user: ${e.toString()}',
                                  );
                                }
                              } finally {
                                if (mounted) {
                                  setState(() => _isDeleting = false);
                                }
                              }
                            },
                          ),
                        ],
                      ),
                    ),
                  ),
                ),
              ),
            ),
    );
  }
}
