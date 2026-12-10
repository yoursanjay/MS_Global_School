import 'dart:async';

import 'package:firebase_core/firebase_core.dart';
import 'package:flutter/material.dart';

import 'app.dart';
import 'firebase_options.dart';

Future<void> main() async {
  runZonedGuarded(
    () {
      WidgetsFlutterBinding.ensureInitialized();
      ErrorWidget.builder = (details) {
        debugPrint(
          'FLUTTER WIDGET BUILD ERROR: ${details.exceptionAsString()}',
        );
        debugPrintStack(stackTrace: details.stack);
        return const _StartupErrorScreen();
      };

      runApp(const SchoolApp());
      unawaited(_initializeFirebase());
    },
    (Object error, StackTrace stackTrace) {
      debugPrint('UNHANDLED ASYNC ERROR: $error');
      debugPrintStack(stackTrace: stackTrace);
    },
  );
}

Future<void> _initializeFirebase() async {
  try {
    final firebaseApp = await Firebase.initializeApp(
      options: DefaultFirebaseOptions.currentPlatform,
    ).timeout(const Duration(seconds: 8));
    debugPrint(
      'Firebase initialized: projectId=${firebaseApp.options.projectId}, '
      'appId=${firebaseApp.options.appId}, authDomain=${firebaseApp.options.authDomain}',
    );
  } catch (error, stackTrace) {
    debugPrint('FIREBASE INITIALIZATION ERROR: ${error.runtimeType}: $error');
    debugPrintStack(stackTrace: stackTrace);
  }
}

class _StartupErrorScreen extends StatelessWidget {
  const _StartupErrorScreen();

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      debugShowCheckedModeBanner: false,
      home: Scaffold(
        body: SafeArea(
          child: Center(
            child: Padding(
              padding: const EdgeInsets.all(24),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  const Icon(
                    Icons.error_outline,
                    color: Colors.redAccent,
                    size: 48,
                  ),
                  const SizedBox(height: 16),
                  const Text(
                    "We couldn't start the app",
                    textAlign: TextAlign.center,
                    style: TextStyle(fontSize: 20, fontWeight: FontWeight.w600),
                  ),
                  const SizedBox(height: 8),
                  const Text(
                    'Please try again. Your saved sign-in is unchanged.',
                    textAlign: TextAlign.center,
                  ),
                  const SizedBox(height: 20),
                  FilledButton.icon(
                    onPressed: () => runApp(const SchoolApp()),
                    icon: const Icon(Icons.refresh),
                    label: const Text('Retry'),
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
