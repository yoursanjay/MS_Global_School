import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../models/news_item.dart';
import '../../models/school_info.dart';
import '../../generated/l10n/app_localizations.dart';
import '../../routes/app_routes.dart';
import '../../services/dummy_data_service.dart';
import '../../services/school_config_service.dart';
import '../../services/social_url_service.dart';
import '../../services/app_state.dart';
import '../../services/user_menu_state.dart';
import '../../theme/app_colors.dart';
import '../../theme/app_text_styles.dart';
import '../../utils/safe_image_helper.dart';
import '../../widgets/admin_bottom_nav.dart';
import '../../widgets/cards/important_news_marquee.dart';
import '../../widgets/dashboard_extra_quick_access.dart';
import '../../widgets/dashboard_icon_grid.dart';
import '../../widgets/help_menu_screen.dart';
import '../../widgets/user_action_menu.dart';
import '../support/support_screen.dart';

/// Admin dashboard page matching the requested layout.
class AdminDashboard extends StatefulWidget {
  const AdminDashboard({super.key});

  @override
  State<AdminDashboard> createState() => _AdminDashboardState();
}

class _AdminDashboardState extends State<AdminDashboard> {
  int _selectedBottomIndex = 0;

  Future<void> _openUrl(
    BuildContext context,
    String value,
    String unavailableMessage,
  ) async {
    final uri = Uri.tryParse(value.trim());
    if (uri == null ||
        !const ['http', 'https'].contains(uri.scheme.toLowerCase()) ||
        uri.host.isEmpty) {
      if (context.mounted) {
        ScaffoldMessenger.of(
          context,
        ).showSnackBar(SnackBar(content: Text(unavailableMessage)));
      }
      return;
    }
    if (!await launchUrl(uri, mode: LaunchMode.externalApplication) &&
        context.mounted) {
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(const SnackBar(content: Text('Unable to open the link.')));
    }
  }

  Future<void> _openSocialUrl(
    BuildContext context,
    Future<String> Function() fetcher,
    String unavailableMessage,
  ) async {
    try {
      final url = await fetcher();
      if (!context.mounted) return;
      await _openUrl(context, url, unavailableMessage);
    } catch (_) {
      if (context.mounted) {
        ScaffoldMessenger.of(
          context,
        ).showSnackBar(SnackBar(content: Text(unavailableMessage)));
      }
    }
  }

  Future<void> _openWhatsapp(BuildContext context) async {
    try {
      final config = await SocialUrlService().getWhatsappConfig();
      final phone = (config['phoneNumber'] ?? '').replaceAll(
        RegExp(r'[^0-9]'),
        '',
      );
      if (phone.isEmpty) {
        if (context.mounted) {
          ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(content: Text('WhatsApp link is not available.')),
          );
        }
        return;
      }
      final text = (config['text'] ?? '').trim();
      final uri = Uri.parse(
        'https://wa.me/$phone${text.isEmpty ? '' : '?text=${Uri.encodeComponent(text)}'}',
      );
      if (!await launchUrl(uri, mode: LaunchMode.externalApplication) &&
          context.mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Unable to open WhatsApp.')),
        );
      }
    } catch (_) {
      if (context.mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('WhatsApp link is not available.')),
        );
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    return PopScope(
      canPop: !context.watch<UserMenuState>().isOpen,
      onPopInvokedWithResult: (didPop, result) {
        if (!didPop && context.read<UserMenuState>().isOpen) {
          context.read<UserMenuState>().close();
        }
      },
      child: Scaffold(
        backgroundColor: AppColors.white,
        appBar: AppBar(
          backgroundColor: AppColors.topBar,
          centerTitle: true,
          title: Text(
            context.watch<SchoolConfigService>().schoolName,
            style: AppTextStyles.appTitle,
          ),
          automaticallyImplyLeading: false,
        ),
        body: Stack(
          children: [
            // Main body content
            _selectedBottomIndex == 2
                ? const HelpMenuScreen()
                : _selectedBottomIndex == 3
                ? const SupportScreen()
                : FutureBuilder<SchoolInfo>(
                    future: DummyDataService.getSchoolInfo(),
                    builder: (context, snapshot) {
                      final config = context.watch<SchoolConfigService>();
                      final schoolName = config.schoolName.isNotEmpty
                          ? config.schoolName
                          : snapshot.data?.name ?? 'M.S Global School';
                      final welcomeText = config.welcome.isNotEmpty
                          ? config.welcome
                          : 'Welcome ${context.watch<AppState>().currentUserId ?? 'Admin'}';

                      return SingleChildScrollView(
                        padding: const EdgeInsets.fromLTRB(0, 0, 0, 16),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [
                            Padding(
                              padding: const EdgeInsets.only(
                                top: 12,
                                bottom: 12,
                              ),
                              child: SizedBox(
                                width: double.infinity,
                                height: 220,
                                child: SafeImageHelper.buildImage(
                                  source: config.posterDisplaySource,
                                  fit: BoxFit.cover,
                                  width: double.infinity,
                                  height: double.infinity,
                                  placeholder: Container(
                                    color: const Color(0xFF1AA596),
                                  ),
                                  fallback: Container(
                                    width: double.infinity,
                                    height: double.infinity,
                                    color: const Color(0xFF1AA596),
                                    alignment: Alignment.center,
                                    child: Text(
                                      'School Poster\\n(W-1920 x H-1080)',
                                      textAlign: TextAlign.center,
                                      style: GoogleFonts.poppins(
                                        fontSize: 22,
                                        fontWeight: FontWeight.w600,
                                        color: AppColors.primaryText,
                                      ),
                                    ),
                                  ),
                                ),
                              ),
                            ),
                            const SizedBox(height: 10),
                            Text(
                              schoolName,
                              textAlign: TextAlign.center,
                              style: AppTextStyles.sectionTitle,
                            ),
                            const SizedBox(height: 4),
                            Text(
                              welcomeText,
                              textAlign: TextAlign.center,
                              style: GoogleFonts.poppins(
                                fontSize: 14,
                                fontWeight: FontWeight.w500,
                                color: AppColors.secondaryText,
                              ),
                            ),
                            const SizedBox(height: 12),
                            Padding(
                              padding: EdgeInsets.zero,
                              child: ImportantNewsMarquee(
                                items: config.runningItems
                                    .map(
                                      (t) =>
                                          NewsItem(title: t, description: ''),
                                    )
                                    .toList(),
                                height: 30,
                              ),
                            ),
                            const SizedBox(height: 16),
                            Padding(
                              padding: const EdgeInsets.fromLTRB(16, 0, 16, 0),
                              child: Text(
                                l10n.quickAccess,
                                style: GoogleFonts.poppins(
                                  fontSize: 16,
                                  fontWeight: FontWeight.w600,
                                  color: const Color(0xFF222222),
                                ),
                              ),
                            ),
                            Padding(
                              padding: const EdgeInsets.fromLTRB(16, 2, 16, 0),
                              child: Text(
                                l10n.quickAccessDescription,
                                style: GoogleFonts.poppins(
                                  fontSize: 11,
                                  fontWeight: FontWeight.w400,
                                  color: const Color(0xFF666666),
                                ),
                              ),
                            ),
                            const SizedBox(height: 8),
                            Padding(
                              padding: const EdgeInsets.fromLTRB(16, 0, 16, 0),
                              child: DashboardExtraQuickAccess(
                                crossAxisCount: 5,
                                appBarTitle: l10n.quickAccess,
                                leadingItems: [
                                  _QuickAction(
                                    icon: Icons.message,
                                    label: l10n.messages,
                                    color: Color(0xFFFF7043),
                                    onTap: () => Navigator.of(
                                      context,
                                    ).pushNamed(AppRoutes.adminQuickMessages),
                                  ),
                                  _QuickAction(
                                    icon: Icons.calendar_month,
                                    label: l10n.calendar,
                                    color: Color(0xFFE53935),
                                    onTap: () => Navigator.of(
                                      context,
                                    ).pushNamed(AppRoutes.adminQuickCalendar),
                                  ),
                                  _QuickAction(
                                    icon: Icons.dashboard,
                                    label: l10n.dashboardSummary,
                                    color: Color(0xFF1E4D8F),
                                    onTap: () =>
                                        Navigator.of(context).pushNamed(
                                          AppRoutes.adminQuickDashboardSummary,
                                        ),
                                  ),
                                  _QuickAction(
                                    icon: Icons.edit,
                                    label: l10n.writeMessage,
                                    color: Color(0xFFBF360C),
                                    onTap: () =>
                                        Navigator.of(context).pushNamed(
                                          AppRoutes.adminQuickWriteMessage,
                                        ),
                                  ),
                                  _QuickAction(
                                    icon: Icons.assignment_turned_in,
                                    label: l10n.pta,
                                    color: Color(0xFF5E7D1F),
                                    onTap: () => Navigator.of(
                                      context,
                                    ).pushNamed(AppRoutes.adminQuickPtm),
                                  ),
                                ],
                                onGroupClassBusTap: () => Navigator.of(
                                  context,
                                ).pushNamed(AppRoutes.adminQuickGroupsClassBus),
                                onCheckApproveTap: () => Navigator.of(
                                  context,
                                ).pushNamed(AppRoutes.adminQuickCheckApproval),
                                onUniRouteZ2Tap: () => Navigator.of(
                                  context,
                                ).pushNamed(AppRoutes.adminQuickTrackUniRoute),
                                onSp7Tap: () => Navigator.of(
                                  context,
                                ).pushNamed(AppRoutes.adminQuickTrackSp),
                                onTrackTap: () => Navigator.of(
                                  context,
                                ).pushNamed(AppRoutes.adminQuickTrack),
                              ),
                            ),
                            const Padding(
                              padding: EdgeInsets.symmetric(vertical: 8),
                              child: Divider(
                                height: 1,
                                thickness: 1,
                                color: Color(0xFFE0E0E0),
                              ),
                            ),
                            const SizedBox(height: 18),
                            Padding(
                              padding: const EdgeInsets.fromLTRB(16, 0, 16, 0),
                              child: Text(
                                l10n.knowYourSchool,
                                style: GoogleFonts.poppins(
                                  fontSize: 16,
                                  fontWeight: FontWeight.w600,
                                  color: const Color(0xFF222222),
                                ),
                              ),
                            ),
                            const SizedBox(height: 10),
                            Padding(
                              padding: const EdgeInsets.fromLTRB(16, 0, 16, 0),
                              child: DashboardIconGrid(
                                children: [
                                  _SchoolLinkChip(
                                    icon: Icons.language,
                                    label: l10n.website,
                                    color: Color(0xFF4CAF50),
                                    onTap: () => _openUrl(
                                      context,
                                      context
                                          .read<SchoolConfigService>()
                                          .websiteUrl,
                                      'School website link is not available.',
                                    ),
                                  ),
                                  _SchoolLinkChip(
                                    icon: Icons.school,
                                    label: l10n.schoolHandbook,
                                    color: Color(0xFFF59E0B),
                                    onTap: () => Navigator.of(
                                      context,
                                    ).pushNamed(AppRoutes.staffHandbook),
                                  ),
                                  _SchoolLinkChip(
                                    icon: Icons.event,
                                    label: l10n.eventsCalendar,
                                    color: Color(0xFFF44336),
                                    onTap: () =>
                                        Navigator.of(context).pushNamed(
                                          AppRoutes.staffEventsCelebration,
                                        ),
                                  ),
                                  _SchoolLinkChip(
                                    icon: Icons.folder_copy_outlined,
                                    label: l10n.schoolResources,
                                    color: Color(0xFF8D6E63),
                                    onTap: () => Navigator.of(
                                      context,
                                    ).pushNamed(AppRoutes.schoolResources),
                                  ),
                                  _SchoolLinkChip(
                                    icon: Icons.newspaper,
                                    label: l10n.newsletter,
                                    color: Color(0xFF5C84C3),
                                    onTap: () =>
                                        Navigator.of(context).pushNamed(
                                          AppRoutes.adminDashboardNewsletter,
                                        ),
                                  ),
                                  _SchoolLinkChip(
                                    icon: Icons.announcement,
                                    label: l10n.announcement,
                                    color: Color(0xFF43A047),
                                    onTap: () => Navigator.of(
                                      context,
                                    ).pushNamed(AppRoutes.staffAnnouncements),
                                  ),
                                  _SchoolLinkChip(
                                    icon: Icons.people,
                                    label: l10n.demography,
                                    color: Color(0xFF388E3C),
                                    onTap: () =>
                                        Navigator.of(context).pushNamed(
                                          AppRoutes.adminDashboardDemography,
                                        ),
                                  ),
                                  _SchoolLinkChip(
                                    icon: Icons.facebook,
                                    label: l10n.facebook,
                                    color: Color(0xFF3B5998),
                                    onTap: () => _openSocialUrl(
                                      context,
                                      SocialUrlService().getFacebookUrl,
                                      'Facebook link is not available.',
                                    ),
                                  ),
                                  _SchoolLinkChip(
                                    icon: Icons.ondemand_video,
                                    label: l10n.youtube,
                                    color: Color(0xFFD32F2F),
                                    onTap: () => _openSocialUrl(
                                      context,
                                      SocialUrlService().getYoutubeUrl,
                                      'YouTube link is not available.',
                                    ),
                                  ),
                                  _SchoolLinkChip(
                                    icon: Icons.chat,
                                    label: l10n.whatsapp,
                                    color: Color(0xFF25D366),
                                    onTap: () => _openWhatsapp(context),
                                  ),
                                  _SchoolLinkChip(
                                    icon: Icons.camera_alt,
                                    label: l10n.instagram,
                                    color: Color(0xFFE1306C),
                                    onTap: () => _openSocialUrl(
                                      context,
                                      SocialUrlService().getInstagramUrl,
                                      'Instagram link is not available.',
                                    ),
                                  ),
                                  _SchoolLinkChip(
                                    icon: Icons.library_books,
                                    label: l10n.library,
                                    color: Color(0xFF795548),
                                    onTap: () =>
                                        Navigator.of(context).pushNamed(
                                          AppRoutes
                                              .adminKnowYourSchoolLibraryEdit,
                                        ),
                                  ),
                                ],
                              ),
                            ),
                            const Padding(
                              padding: EdgeInsets.symmetric(vertical: 8),
                              child: Divider(
                                height: 1,
                                thickness: 1,
                                color: Color(0xFFE0E0E0),
                              ),
                            ),
                            const SizedBox(height: 18),
                            Padding(
                              padding: const EdgeInsets.fromLTRB(16, 0, 16, 0),
                              child: Text(
                                'Other Options',
                                style: GoogleFonts.poppins(
                                  fontSize: 16,
                                  fontWeight: FontWeight.w600,
                                  color: const Color(0xFF222222),
                                ),
                              ),
                            ),
                            const SizedBox(height: 10),
                            Padding(
                              padding: const EdgeInsets.fromLTRB(16, 0, 16, 0),
                              child: DashboardIconGrid(
                                children: [
                                  _QuickAction(
                                    icon: Icons.menu,
                                    label: l10n.otherMenu,
                                    color: Color(0xFFB91C1C),
                                    onTap: () {
                                      Navigator.of(
                                        context,
                                      ).pushNamed(AppRoutes.adminOtherOptions);
                                    },
                                  ),
                                  _QuickAction(
                                    icon: Icons.group,
                                    label: l10n.listStudents,
                                    color: Color(0xFFF59E0B),
                                    onTap: () {
                                      Navigator.of(
                                        context,
                                      ).pushNamed(AppRoutes.adminListStudents);
                                    },
                                  ),
                                  _QuickAction(
                                    icon: Icons.person,
                                    label: l10n.listTeachers,
                                    color: Color(0xFFF43F5E),
                                    onTap: () {
                                      Navigator.of(
                                        context,
                                      ).pushNamed(AppRoutes.adminListTeachers);
                                    },
                                  ),
                                  _QuickAction(
                                    icon: Icons.class_,
                                    label: l10n.listClasses,
                                    color: Color(0xFF16A34A),
                                    onTap: () {
                                      Navigator.of(
                                        context,
                                      ).pushNamed(AppRoutes.adminListClasses);
                                    },
                                  ),
                                  _QuickAction(
                                    icon: Icons.group_work,
                                    label: l10n.listOtherGroups,
                                    color: Color(0xFF7C3AED),
                                    onTap: () {
                                      Navigator.of(
                                        context,
                                      ).pushNamed(AppRoutes.adminOtherGroups);
                                    },
                                  ),
                                  _QuickAction(
                                    icon: Icons.edit,
                                    label: l10n.write,
                                    color: Color(0xFFF97316),
                                    onTap: () {
                                      Navigator.of(
                                        context,
                                      ).pushNamed(AppRoutes.adminWrite);
                                    },
                                  ),
                                  _QuickAction(
                                    icon: Icons.newspaper,
                                    label: l10n.schoolNews,
                                    color: Color(0xFF3B82F6),
                                    onTap: () {
                                      Navigator.of(
                                        context,
                                      ).pushNamed(AppRoutes.adminSchoolNews);
                                    },
                                  ),
                                  _QuickAction(
                                    icon: Icons.medical_services,
                                    label: l10n.medicalEventList,
                                    color: Color(0xFF92400E),
                                    onTap: () {
                                      Navigator.of(context).pushNamed(
                                        AppRoutes.adminMedicalEventList,
                                      );
                                    },
                                  ),
                                  _QuickAction(
                                    icon: Icons.location_on,
                                    label: l10n.trackBusGps,
                                    color: Color(0xFF0EA5E9),
                                    onTap: () {
                                      Navigator.of(
                                        context,
                                      ).pushNamed(AppRoutes.adminTrackBusGps);
                                    },
                                  ),
                                  _QuickAction(
                                    icon: Icons.badge,
                                    label: l10n.employeeAttendance,
                                    color: Color(0xFF2563EB),
                                    onTap: () {
                                      Navigator.of(context).pushNamed(
                                        AppRoutes.adminEmployeeAttendance,
                                      );
                                    },
                                  ),
                                  _QuickAction(
                                    icon: Icons.approval,
                                    label: l10n.employeeLeaveApproval,
                                    color: Color(0xFF16A34A),
                                    onTap: () {
                                      Navigator.of(context).pushNamed(
                                        AppRoutes.adminEmpLeaveApproval,
                                      );
                                    },
                                  ),
                                  _QuickAction(
                                    icon: Icons.people_alt,
                                    label: l10n.oneOnOne,
                                    color: Color(0xFF4F46E5),
                                    onTap: () {
                                      Navigator.of(
                                        context,
                                      ).pushNamed(AppRoutes.adminOneOnOne);
                                    },
                                  ),
                                  _QuickAction(
                                    icon: Icons.door_front_door,
                                    label: 'Gate\nRegister',
                                    color: Color(0xFF10B981),
                                    onTap: () {
                                      Navigator.of(
                                        context,
                                      ).pushNamed(AppRoutes.adminGateRegister);
                                    },
                                  ),
                                ],
                              ),
                            ),
                            const Padding(
                              padding: EdgeInsets.symmetric(vertical: 8),
                              child: Divider(
                                height: 1,
                                thickness: 1,
                                color: Color(0xFFE0E0E0),
                              ),
                            ),
                          ],
                        ),
                      );
                    },
                  ),

            // Transparent overlay to close menu when tapping outside
            if (context.watch<UserMenuState>().isOpen)
              Positioned.fill(
                child: GestureDetector(
                  onTap: () => context.read<UserMenuState>().close(),
                  child: Container(color: Colors.transparent),
                ),
              ),

            // User action menu (appears above the navigation bar)
            if (context.watch<UserMenuState>().isOpen)
              UserActionMenu(
                onProfileTap: () async {
                  context.read<UserMenuState>().close();
                  if (!mounted) return;
                  await Navigator.of(
                    context,
                  ).pushNamed(AppRoutes.adminUserProfile);
                },
                onPasswordTap: () async {
                  context.read<UserMenuState>().close();
                  if (!mounted) return;
                  await Navigator.of(
                    context,
                  ).pushNamed(AppRoutes.adminChangePassword);
                },
              ),
          ],
        ),
        bottomNavigationBar: AdminBottomNavigationBar(
          currentIndex: _selectedBottomIndex,
          onItemSelected: (index) async {
            switch (index) {
              case 0:
                Navigator.of(context).pushNamedAndRemoveUntil(
                  AppRoutes.adminDashboard,
                  (route) => false,
                );
                break;
              case 2:
                setState(() => _selectedBottomIndex = 2);
                break;
              case 3:
                setState(() => _selectedBottomIndex = 3);
                break;
            }
          },
        ),
      ),
    );
  }
}

class _QuickAction extends StatelessWidget {
  const _QuickAction({
    required this.icon,
    required this.label,
    required this.color,
    this.onTap,
  });

  final IconData icon;
  final String label;
  final Color color;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      onTap: onTap,
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Container(
            width: 32,
            height: 32,
            decoration: BoxDecoration(
              color: color,
              borderRadius: BorderRadius.circular(8),
            ),
            child: Icon(icon, size: 16, color: AppColors.white),
          ),
          const SizedBox(height: 4),
          Expanded(
            child: Text(
              label,
              textAlign: TextAlign.center,
              maxLines: 3,
              softWrap: true,
              overflow: TextOverflow.visible,
              style: GoogleFonts.poppins(
                fontSize: 10,
                fontWeight: FontWeight.w400,
                color: const Color(0xFF222222),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _SchoolLinkChip extends StatelessWidget {
  const _SchoolLinkChip({
    required this.icon,
    required this.label,
    required this.color,
    this.onTap,
  });

  final IconData icon;
  final String label;
  final Color color;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      onTap: onTap,
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Container(
            width: 32,
            height: 32,
            decoration: BoxDecoration(
              color: color,
              borderRadius: BorderRadius.circular(8),
            ),
            child: Icon(icon, size: 16, color: AppColors.white),
          ),
          const SizedBox(height: 4),
          SizedBox(
            height: 45,
            child: Text(
              label,
              textAlign: TextAlign.center,
              maxLines: 3,
              overflow: TextOverflow.visible,
              style: GoogleFonts.poppins(
                fontSize: 10,
                fontWeight: FontWeight.w400,
                color: const Color(0xFF222222),
              ),
            ),
          ),
        ],
      ),
    );
  }
}
