import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../models/school_info.dart';
import '../../routes/app_routes.dart';
import '../../services/app_state.dart';
import '../../services/dummy_data_service.dart';
import '../../services/splash_config_service.dart';
import '../../theme/app_colors.dart';
import '../../widgets/splash_branding_content.dart';

/// Splash screen with founder image and school branding.
class SplashScreen extends StatefulWidget {
  const SplashScreen({super.key, this.targetRoute});

  final String? targetRoute;

  @override
  State<SplashScreen> createState() => _SplashScreenState();
}

class _SplashScreenState extends State<SplashScreen> {
  bool _hasNavigated = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      Future.delayed(const Duration(seconds: 1), _navigateNext);
    });
  }

  Future<void> _navigateNext() async {
    // Prevent duplicate navigation calls
    if (_hasNavigated || !mounted) return;
    _hasNavigated = true;

    final appState = context.read<AppState>();

    // Let route authorization inspect a fully loaded authentication state.
    try {
      await appState.initialization.timeout(const Duration(seconds: 6));
    } catch (e) {
      debugPrint('ERROR: AppState initialization failed: $e');
    }

    if (!mounted) return;

    // If a specific target route was requested, navigate there directly
    if (widget.targetRoute != null && widget.targetRoute != AppRoutes.splash) {
      Navigator.of(context).pushReplacementNamed(widget.targetRoute!);
      return;
    }

    // Navigation logic based on authentication and language state:
    // 1. If not logged in AND no language selected -> go to language selection
    // 2. If not logged in AND language selected -> go to login/main page
    // 3. If logged in AND no language selected -> go to language selection
    // 4. If logged in AND language selected -> go to main/dashboard

    final hasLanguage = appState.hasSelectedLanguage;
    final isLoggedIn = appState.isLoggedIn;

    late String nextRoute;
    if (!hasLanguage) {
      // User must select language first
      nextRoute = AppRoutes.language;
    } else if (!isLoggedIn) {
      // User is logged out, go to login/main page
      nextRoute = AppRoutes.main;
    } else {
      // User is logged in with language selected, go to main (which handles the dashboard routing)
      nextRoute = AppRoutes.main;
    }

    if (!mounted) return;
    Navigator.of(context).pushReplacementNamed(nextRoute);
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: AppColors.primary,
      body: DecoratedBox(
        decoration: const BoxDecoration(color: AppColors.primary),
        child: SafeArea(
          child: LayoutBuilder(
            builder: (context, constraints) {
              final isCompact = constraints.maxWidth < 420;
              final horizontalPadding = isCompact ? 20.0 : 32.0;
              final verticalInset = isCompact ? 48.0 : 80.0;

              return SingleChildScrollView(
                padding: EdgeInsets.symmetric(
                  horizontal: horizontalPadding,
                  vertical: isCompact ? 24 : 40,
                ),
                child: ConstrainedBox(
                  constraints: BoxConstraints(
                    minHeight: (constraints.maxHeight - verticalInset)
                        .clamp(0.0, double.infinity)
                        .toDouble(),
                  ),
                  child: Center(
                    child: ConstrainedBox(
                      constraints: const BoxConstraints(maxWidth: 620),
                      child: FutureBuilder<SchoolInfo>(
                        future: DummyDataService.getSchoolInfo(),
                        builder: (context, snapshot) {
                          final info = snapshot.data;
                          final splashConfig = context
                              .watch<SplashConfigService>();

                          final titleText = splashConfig.title.isNotEmpty
                              ? splashConfig.title
                              : (info?.name.isNotEmpty == true
                                    ? info!.name
                                    : 'M.S Global School');
                          final subtitleText = splashConfig.subtitle.isNotEmpty
                              ? splashConfig.subtitle
                              : (info?.motto ?? '');
                          final since = splashConfig.since.trim();

                          return SplashBrandingContent(
                            title: titleText,
                            subtitle: subtitleText,
                            since: since,
                            quote: splashConfig.quote,
                            image: splashConfig.imageBase64,
                            imageScale: splashConfig.imageScale,
                            imageOffsetX: splashConfig.imageOffsetX,
                            imageOffsetY: splashConfig.imageOffsetY,
                          );
                        },
                      ),
                    ),
                  ),
                ),
              );
            },
          ),
        ),
      ),
    );
  }
}
