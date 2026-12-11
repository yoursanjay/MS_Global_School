import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../screens/login/mandatory_password_change_screen.dart';
import '../services/app_state.dart';
import '../services/user_service.dart';

class MandatoryPasswordChangeGate extends StatelessWidget {
  const MandatoryPasswordChangeGate({
    super.key,
    required this.child,
    required this.onPasswordChanged,
    this.userService,
  });

  final Widget child;
  final VoidCallback onPasswordChanged;
  final UserService? userService;

  @override
  Widget build(BuildContext context) {
    final mustChangePassword = context.watch<AppState>().mustChangePassword;
    if (!mustChangePassword) return child;

    return Stack(
      fit: StackFit.expand,
      children: [
        Offstage(
          offstage: true,
          child: AbsorbPointer(
            absorbing: true,
            child: ExcludeSemantics(
              child: TickerMode(enabled: false, child: child),
            ),
          ),
        ),
        Positioned.fill(
          child: MandatoryPasswordChangeScreen(
            onPasswordChanged: onPasswordChanged,
            userService: userService,
          ),
        ),
      ],
    );
  }
}
