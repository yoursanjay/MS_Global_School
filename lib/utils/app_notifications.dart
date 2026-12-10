import 'package:flutter/material.dart';

/// Reusable floating confirmation and error popups for save/delete operations.
class AppNotifications {
  AppNotifications._();

  static void showSaved(
    BuildContext context, {
    String message = 'Saved successfully!',
  }) {
    _show(
      context,
      message: message,
      backgroundColor: const Color(0xFF1B8A4B),
      icon: Icons.check_circle_outline,
      iconColor: const Color(0xFFB9F6CA),
      duration: const Duration(milliseconds: 2500),
    );
  }

  static void showDeleted(
    BuildContext context, {
    String message = 'Deleted successfully!',
  }) {
    _show(
      context,
      message: message,
      backgroundColor: const Color(0xFFC62828),
      icon: Icons.delete_outline,
      iconColor: Colors.white,
      duration: const Duration(milliseconds: 2500),
    );
  }

  static void showError(BuildContext context, String message) {
    final trimmed = message.trim();
    _show(
      context,
      message: trimmed.isEmpty ? 'Something went wrong.' : trimmed,
      backgroundColor: const Color(0xFFD84315),
      icon: Icons.error_outline,
      iconColor: Colors.white,
      duration: const Duration(seconds: 3),
    );
  }

  static void _show(
    BuildContext context, {
    required String message,
    required Color backgroundColor,
    required IconData icon,
    required Color iconColor,
    required Duration duration,
  }) {
    final messenger = ScaffoldMessenger.maybeOf(context);
    if (messenger == null) {
      return;
    }

    messenger
      ..hideCurrentSnackBar()
      ..showSnackBar(
        SnackBar(
          behavior: SnackBarBehavior.floating,
          backgroundColor: Colors.transparent,
          elevation: 0,
          duration: duration,
          margin: const EdgeInsets.fromLTRB(16, 0, 16, 16),
          padding: EdgeInsets.zero,
          content: Center(
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 460),
              child: Material(
                color: backgroundColor,
                elevation: 6,
                borderRadius: BorderRadius.circular(14),
                child: Padding(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 16,
                    vertical: 12,
                  ),
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Icon(icon, color: iconColor, size: 22),
                      const SizedBox(width: 12),
                      Flexible(
                        child: Text(
                          message,
                          style: const TextStyle(
                            color: Colors.white,
                            fontSize: 14,
                            fontWeight: FontWeight.w600,
                          ),
                        ),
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
