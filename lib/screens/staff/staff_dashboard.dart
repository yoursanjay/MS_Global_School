import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../models/news_item.dart';
import '../../models/group.dart';
import '../../generated/l10n/app_localizations.dart';
import '../../routes/app_routes.dart';
import '../../services/app_state.dart';
import '../../services/class_service.dart';
import '../../services/school_config_service.dart';
import '../../services/staff_service.dart';
import '../../services/staff_access_service.dart';
import '../../services/social_url_service.dart';
import '../../theme/app_colors.dart';
import '../../theme/app_text_styles.dart';
import '../../utils/safe_image_helper.dart';
import '../../widgets/cards/important_news_marquee.dart';
import '../../widgets/staff_footer.dart';
import '../../widgets/dashboard_extra_quick_access.dart';
import '../../widgets/dashboard_icon_grid.dart';
import '../../widgets/user_action_popup.dart';
import '../../widgets/help_menu_screen.dart';
import '../../widgets/logout_confirmation_dialog.dart';
import '../messages/messages_page.dart';
import '../support/support_screen.dart';
import '../admin/class_demography_page.dart';

/// Staff dashboard screen matching the supplied design.
class StaffDashboard extends StatefulWidget {
  const StaffDashboard({super.key});

  @override
  State<StaffDashboard> createState() => _StaffDashboardState();
}

class _StaffDashboardState extends State<StaffDashboard> {
  int _selectedBottomIndex = 0;
  String _staffName = 'Staff name';
  String _staffId = '';
  String _staffImageUrl = '';
  bool _staffLoading = true;
  String? _staffError;
  bool _assignedClassLoading = true;
  String? _assignedClassDisplay;
  String? _assignedClassError;

  @override
  void initState() {
    super.initState();
    _loadStaffInformation();
    _loadAssignedClass();
  }

  Future<void> _loadAssignedClass() async {
    try {
      final access = await StaffAccessService().getMine();
      final assignedIds = access.classTeacherIds.toSet();
      if (assignedIds.isEmpty) {
        if (!mounted) return;
        setState(() {
          _assignedClassLoading = false;
          _assignedClassDisplay = null;
        });
        return;
      }

      final classes = await ClassService().getClasses(refresh: true);
      final assignedClass = classes.cast<Group?>().firstWhere(
        (item) => item != null && assignedIds.contains(_classReference(item)),
        orElse: () => null,
      );
      if (!mounted) return;
      setState(() {
        _assignedClassLoading = false;
        _assignedClassDisplay = assignedClass == null
            ? null
            : _formatAssignedClass(assignedClass);
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _assignedClassLoading = false;
        _assignedClassError = error.toString().replaceFirst('Exception: ', '');
      });
    }
  }

  String _classReference(Group group) =>
      group.id.trim().isNotEmpty ? group.id.trim() : group.databaseId.trim();

  String _formatAssignedClass(Group group) {
    final className = group.name.trim().isNotEmpty
        ? group.name.trim()
        : group.id.trim();
    final year = group.year.trim();
    return [className, year].where((value) => value.isNotEmpty).join(' ');
  }

  Widget _assignedClassTitle() {
    final text = _assignedClassLoading
        ? 'Loading...'
        : _assignedClassError != null
        ? 'Unable to load class'
        : _assignedClassDisplay ?? 'No Main Class Assigned';
    return Text(
      text,
      style: GoogleFonts.poppins(
        fontSize: 14,
        fontWeight: FontWeight.w600,
        color: const Color(0xFF222222),
      ),
    );
  }

  Future<void> _loadStaffInformation() async {
    final appState = context.read<AppState>();
    try {
      await appState.initialization.timeout(const Duration(seconds: 6));
    } catch (_) {}
    if (!mounted) return;
    final userId = appState.currentUserId?.trim() ?? '';
    final token = appState.currentAuthToken?.trim() ?? '';
    if (userId.isEmpty || token.isEmpty) {
      setState(() {
        _staffLoading = false;
        _staffName = userId.isEmpty ? 'Staff name' : userId;
        _staffId = userId;
        _staffError = null;
      });
      return;
    }
    try {
      final staff = await StaffService().getCurrentProfile(token: token);
      if (!mounted) return;
      setState(() {
        _staffName = staff.name.isEmpty ? userId : staff.name;
        _staffId = staff.employeeId.isEmpty ? userId : staff.employeeId;
        _staffImageUrl = staff.imageUrl;
        _staffLoading = false;
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _staffLoading = false;
        _staffName = userId.isEmpty ? 'Staff name' : userId;
        _staffId = userId;
        _staffError = null;
      });
    }
  }

  Widget _staffPhoto() {
    const fallback = CircleAvatar(
      radius: 27,
      backgroundColor: Colors.black,
      child: Icon(Icons.person, size: 34, color: AppColors.white),
    );
    if (_staffImageUrl.isEmpty) return fallback;
    if (_staffImageUrl.startsWith('data:')) {
      try {
        final comma = _staffImageUrl.indexOf(',');
        if (comma < 0) return fallback;
        return CircleAvatar(
          radius: 27,
          backgroundImage: MemoryImage(
            base64Decode(_staffImageUrl.substring(comma + 1)),
          ),
        );
      } catch (_) {
        return fallback;
      }
    }
    final uri = Uri.tryParse(_staffImageUrl);
    if (uri == null ||
        !const ['http', 'https'].contains(uri.scheme.toLowerCase()) ||
        uri.host.isEmpty) {
      return fallback;
    }
    return ClipOval(
      child: SizedBox(
        width: 54,
        height: 54,
        child: Image.network(
          _staffImageUrl,
          fit: BoxFit.cover,
          loadingBuilder: (_, child, progress) => progress == null
              ? child
              : const Center(
                  child: SizedBox(
                    width: 18,
                    height: 18,
                    child: CircularProgressIndicator(strokeWidth: 2),
                  ),
                ),
          errorBuilder: (_, _, _) => fallback,
        ),
      ),
    );
  }

  Future<void> _openWebsite(BuildContext context) async {
    await _openUrl(
      context,
      context.read<SchoolConfigService>().websiteUrl,
      'School website link is not available.',
    );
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
        _showMessage(context, unavailableMessage, error: true);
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
          _showMessage(context, 'WhatsApp link is not available.', error: true);
        }
        return;
      }
      final text = (config['text'] ?? '').trim();
      final uri = Uri.parse(
        'https://wa.me/$phone${text.isEmpty ? '' : '?text=${Uri.encodeComponent(text)}'}',
      );
      if (!await launchUrl(uri, mode: LaunchMode.externalApplication) &&
          context.mounted) {
        _showMessage(context, 'Unable to open WhatsApp.', error: true);
      }
    } catch (_) {
      if (context.mounted) {
        _showMessage(context, 'WhatsApp link is not available.', error: true);
      }
    }
  }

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
        _showMessage(context, unavailableMessage, error: true);
      }
      return;
    }
    if (!await launchUrl(uri, mode: LaunchMode.externalApplication) &&
        context.mounted) {
      _showMessage(context, 'Unable to open the link.', error: true);
    }
  }

  void _showMessage(
    BuildContext context,
    String message, {
    bool error = false,
  }) {
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(message),
        backgroundColor: error ? Colors.red.shade700 : null,
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final config = context.watch<SchoolConfigService>();
    return Scaffold(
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
      body: _selectedBottomIndex == 2
          ? const HelpMenuScreen()
          : _selectedBottomIndex == 3
          ? const SupportScreen()
          : SingleChildScrollView(
              padding: const EdgeInsets.fromLTRB(0, 0, 0, 16),
              child: Column(
                children: [
                  const SizedBox(height: 4),
                  if (config.posterDisplaySource != null &&
                      config.posterDisplaySource!.isNotEmpty)
                    Padding(
                      padding: EdgeInsets.zero,
                      child: SizedBox(
                        width: double.infinity,
                        height: 220,
                        child: SafeImageHelper.buildImage(
                          source: config.posterDisplaySource,
                          fit: BoxFit.cover,
                          placeholder: Container(color: AppColors.divider),
                          fallback: Container(
                            color: AppColors.divider,
                            child: const Center(child: Text('School Poster')),
                          ),
                        ),
                      ),
                    ),
                  const SizedBox(height: 4),
                  Text(
                    context.watch<SchoolConfigService>().schoolName,
                    textAlign: TextAlign.center,
                    style: GoogleFonts.poppins(
                      fontSize: 22,
                      fontWeight: FontWeight.w600,
                      color: AppColors.primaryText,
                    ),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    'Welcome ${context.watch<AppState>().currentUserId ?? 'Staff'}',
                    textAlign: TextAlign.center,
                    style: GoogleFonts.poppins(
                      fontSize: 14,
                      fontWeight: FontWeight.w500,
                      color: AppColors.secondaryText,
                    ),
                  ),
                  const SizedBox(height: 12),
                  Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 16),
                    child: ImportantNewsMarquee(
                      items: config.runningItems
                          .map((t) => NewsItem(title: t, description: ''))
                          .toList(),
                      height: 30,
                    ),
                  ),
                  const SizedBox(height: 16),
                  SizedBox(
                    width: double.infinity,
                    child: Padding(
                      padding: const EdgeInsets.fromLTRB(16, 0, 16, 0),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            l10n.quickAccess,
                            textAlign: TextAlign.left,
                            style: GoogleFonts.poppins(
                              fontSize: 15,
                              fontWeight: FontWeight.w600,
                              color: const Color(0xFF222222),
                            ),
                          ),
                          const SizedBox(height: 12),
                        ],
                      ),
                    ),
                  ),
                  const SizedBox(height: 0),
                  Padding(
                    padding: const EdgeInsets.fromLTRB(16, 0, 16, 0),
                    child: DashboardExtraQuickAccess(
                      crossAxisCount: 5,
                      leadingItems: [
                        _QuickAction(
                          icon: Icons.message,
                          label: l10n.messages,
                          color: Color(0xFFFF7043),
                          onTap: () => Navigator.of(context).push(
                            MaterialPageRoute(
                              builder: (_) => const MessagesPage(),
                            ),
                          ),
                        ),
                        _QuickAction(
                          icon: Icons.calendar_month,
                          label: l10n.calendar,
                          color: Color(0xFFE53935),
                          onTap: () => Navigator.of(
                            context,
                          ).pushNamed(AppRoutes.staffEventCalendar),
                        ),
                        _QuickAction(
                          icon: Icons.dashboard,
                          label: l10n.dashboardSummary,
                          color: Color(0xFF1E4D8F),
                          onTap: () => Navigator.of(
                            context,
                          ).pushNamed(AppRoutes.staffOverviewDashboard),
                        ),
                        GestureDetector(
                          onTap: () => Navigator.of(
                            context,
                          ).pushNamed(AppRoutes.staffWriteMessage),
                          child: _QuickAction(
                            icon: Icons.edit,
                            label: l10n.writeMessage,
                            color: Color(0xFFBF360C),
                          ),
                        ),
                        _QuickAction(
                          icon: Icons.assignment,
                          label: 'Request',
                          color: Color(0xFFF4B400),
                          onTap: () => Navigator.of(
                            context,
                          ).pushNamed(AppRoutes.staffRequest),
                        ),
                        _QuickAction(
                          icon: Icons.fact_check,
                          label: 'Campaign Survey',
                          color: Color(0xFF8D6E63),
                          onTap: () => Navigator.of(
                            context,
                          ).pushNamed(AppRoutes.staffCampaignSurvey),
                        ),
                        _QuickAction(
                          icon: Icons.assignment_turned_in,
                          label: l10n.pta,
                          color: Color(0xFF5E7D1F),
                          onTap: () => Navigator.of(
                            context,
                          ).pushNamed(AppRoutes.staffPtm),
                        ),
                      ],
                      onGroupClassBusTap: () => Navigator.of(
                        context,
                      ).pushNamed(AppRoutes.staffGroupsBuses),
                      onCheckApproveTap: () => Navigator.of(
                        context,
                      ).pushNamed(AppRoutes.staffCheckApprove),
                      onUniRouteZ2Tap: () => Navigator.of(
                        context,
                      ).pushNamed(AppRoutes.staffTrackUniRoute),
                      onSp7Tap: () => Navigator.of(
                        context,
                      ).pushNamed(AppRoutes.staffTrackSp7),
                      onTrackTap: () =>
                          Navigator.of(context).pushNamed(AppRoutes.staffTrack),
                    ),
                  ),
                  const SizedBox(height: 18),
                  Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 16),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          'Staff Information',
                          style: GoogleFonts.poppins(
                            fontSize: 15,
                            fontWeight: FontWeight.w600,
                            color: const Color(0xFF222222),
                          ),
                        ),
                        const SizedBox(height: 12),
                        if (_staffLoading)
                          const SizedBox(
                            height: 54,
                            child: Center(
                              child: SizedBox(
                                width: 22,
                                height: 22,
                                child: CircularProgressIndicator(
                                  strokeWidth: 2,
                                ),
                              ),
                            ),
                          )
                        else if (_staffError != null)
                          Row(
                            children: [
                              const Icon(
                                Icons.error_outline,
                                color: Colors.red,
                              ),
                              const SizedBox(width: 8),
                              Expanded(
                                child: Text(
                                  _staffError!,
                                  style: GoogleFonts.poppins(fontSize: 12),
                                ),
                              ),
                              IconButton(
                                onPressed: _loadStaffInformation,
                                icon: const Icon(Icons.refresh),
                                tooltip: 'Retry',
                              ),
                            ],
                          )
                        else
                          Row(
                            children: [
                              _staffPhoto(),
                              const SizedBox(width: 14),
                              Expanded(
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Text(
                                      _staffName,
                                      style: GoogleFonts.poppins(
                                        fontSize: 15,
                                        fontWeight: FontWeight.w500,
                                        color: const Color(0xFF222222),
                                      ),
                                    ),
                                    const SizedBox(height: 1),
                                    Text(
                                      _staffId,
                                      style: GoogleFonts.poppins(
                                        fontSize: 12,
                                        fontWeight: FontWeight.w400,
                                        color: const Color(0xFF5F6368),
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                            ],
                          ),
                        const SizedBox(height: 8),
                        Padding(
                          padding: const EdgeInsets.symmetric(horizontal: 12),
                          child: DashboardIconGrid(
                            children: [
                              _InfoChip(
                                icon: Icons.info,
                                label: 'Staff Info',
                                iconColor: Color(0xFF22C8C8),
                                onTap: () => Navigator.of(
                                  context,
                                ).pushNamed(AppRoutes.staffInfo),
                              ),
                              _InfoChip(
                                icon: Icons.beach_access,
                                label: 'Apply Leave',
                                iconColor: Color(0xFFF57C00),
                                onTap: () => Navigator.of(
                                  context,
                                ).pushNamed(AppRoutes.staffApplyLeave),
                              ),
                              _InfoChip(
                                icon: Icons.swipe,
                                label: 'SwipeAttendance',
                                iconColor: Color(0xFF2E7D32),
                                onTap: () => Navigator.of(
                                  context,
                                ).pushNamed(AppRoutes.staffSwipeAttendance),
                              ),
                              _InfoChip(
                                icon: Icons.meeting_room,
                                label: 'Meeting',
                                iconColor: Color(0xFFD32F2F),
                                onTap: () => Navigator.of(
                                  context,
                                ).pushNamed(AppRoutes.staffMeeting),
                              ),
                              _InfoChip(
                                icon: Icons.folder,
                                label: 'Staff Resources',
                                iconColor: Color(0xFF8D6E63),
                                onTap: () => Navigator.of(
                                  context,
                                ).pushNamed(AppRoutes.staffResources),
                              ),
                              _InfoChip(
                                icon: Icons.menu_book,
                                label: 'Staff Handbook',
                                iconColor: Color(0xFFF4B400),
                                onTap: () => Navigator.of(
                                  context,
                                ).pushNamed(AppRoutes.staffHandbook),
                              ),
                              _InfoChip(
                                icon: Icons.task,
                                label: 'To Do Tasks',
                                iconColor: Color(0xFF0288D1),
                                onTap: () => Navigator.of(
                                  context,
                                ).pushNamed(AppRoutes.staffTodoTasks),
                              ),
                              _InfoChip(
                                icon: Icons.edit_note,
                                label: 'Student Diary Edit',
                                iconColor: Color(0xFF7B1FA2),
                                onTap: () => Navigator.of(context).pushNamed(
                                  AppRoutes.teacherDiarySummary,
                                  arguments: Group(
                                    id: 'grade-10-c',
                                    name: 'Grade 10 C',
                                    year: '2026-27',
                                  ),
                                ),
                              ),
                            ],
                          ),
                        ),
                        const SizedBox(height: 18),
                        Text(
                          'Classes/Groups',
                          style: GoogleFonts.poppins(
                            fontSize: 15,
                            fontWeight: FontWeight.w600,
                            color: const Color(0xFF222222),
                          ),
                        ),
                        const SizedBox(height: 10),
                        Container(
                          decoration: BoxDecoration(
                            color: AppColors.white,
                            borderRadius: BorderRadius.circular(12),
                            border: Border.all(color: AppColors.border),
                            boxShadow: [
                              BoxShadow(
                                color: AppColors.primary.withValues(
                                  alpha: 0.06,
                                ),
                                blurRadius: 12,
                                offset: const Offset(0, 4),
                              ),
                            ],
                          ),
                          padding: const EdgeInsets.all(14),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              _assignedClassTitle(),
                              const SizedBox(height: 12),
                              DashboardIconGrid(
                                children: [
                                  _ClassAction(
                                    icon: Icons.message,
                                    label: 'Write Group\nMessages',
                                    color: Color(0xFF4CAF50),
                                    onTap: () =>
                                        Navigator.of(context).pushNamed(
                                          AppRoutes.staffWriteGroupMessage,
                                        ),
                                  ),
                                  _ClassAction(
                                    icon: Icons.upload_file,
                                    label: 'Upload\nHW,CW',
                                    color: Color(0xFFD32F2F),
                                    onTap: () => Navigator.of(
                                      context,
                                    ).pushNamed(AppRoutes.staffUploadHomework),
                                  ),
                                  GestureDetector(
                                    onTap: () => Navigator.of(
                                      context,
                                    ).pushNamed(AppRoutes.studentMoreOptions),
                                    child: const _ClassAction(
                                      icon: Icons.more_horiz,
                                      label: 'More Options',
                                      color: Color(0xFF1976D2),
                                    ),
                                  ),
                                ],
                              ),
                            ],
                          ),
                        ),
                        const SizedBox(height: 18),
                        Text(
                          l10n.knowYourSchool,
                          style: GoogleFonts.poppins(
                            fontSize: 15,
                            fontWeight: FontWeight.w600,
                            color: const Color(0xFF222222),
                          ),
                        ),
                        const SizedBox(height: 10),
                        DashboardIconGrid(
                          children: [
                            _SchoolLinkChip(
                              icon: Icons.language,
                              label: l10n.website,
                              color: Color(0xFF4CAF50),
                              onTap: () => _openWebsite(context),
                            ),
                            _SchoolLinkChip(
                              icon: Icons.school,
                              label: l10n.schoolHandbook,
                              color: Color(0xFFFFC107),
                              routeName: AppRoutes.staffHandbook,
                            ),
                            _SchoolLinkChip(
                              icon: Icons.event,
                              label: l10n.eventsCalendar,
                              color: Color(0xFFF44336),
                              routeName: AppRoutes.staffEventsCelebration,
                            ),
                            _SchoolLinkChip(
                              icon: Icons.folder_copy_outlined,
                              label: l10n.schoolResources,
                              color: Color(0xFF8D6E63),
                              routeName: AppRoutes.schoolResources,
                            ),
                            _SchoolLinkChip(
                              icon: Icons.newspaper,
                              label: l10n.newsletter,
                              color: Color(0xFF5C84C3),
                              onTap: () => Navigator.of(
                                context,
                              ).pushNamed(AppRoutes.adminDashboardNewsletter),
                            ),
                            _SchoolLinkChip(
                              icon: Icons.announcement,
                              label: l10n.announcement,
                              color: Color(0xFF43A047),
                              routeName: AppRoutes.staffAnnouncements,
                            ),
                            _SchoolLinkChip(
                              icon: Icons.people,
                              label: l10n.demography,
                              color: Color(0xFF388E3C),
                              onTap: () => Navigator.of(context).push(
                                MaterialPageRoute(
                                  builder: (_) => ClassDemographyPage(
                                    group: Group(
                                      id: 'grade-10-c',
                                      name: 'Grade 10 C',
                                      year: '2026-27',
                                    ),
                                    isStaffView: true,
                                  ),
                                ),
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
                              onTap: () => AppRoutes.openLibrary(context),
                            ),
                          ],
                        ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
      bottomNavigationBar: StaffFooter(
        currentIndex: _selectedBottomIndex,
        onItemSelected: (index) async {
          if (index == 1 && context.read<AppState>().isLoggedIn) {
            showUserActionPopup(context);
            return;
          }

          if (index == 2) {
            setState(() => _selectedBottomIndex = 2);
            return;
          }

          if (index == 4) {
            await confirmAndLogout(context);
            return;
          }

          setState(() {
            _selectedBottomIndex = index;
          });
        },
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
      behavior: HitTestBehavior.opaque,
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
          Text(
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
        ],
      ),
    );
  }
}

class _InfoChip extends StatelessWidget {
  const _InfoChip({
    required this.icon,
    required this.label,
    required this.iconColor,
    required this.onTap,
  });

  final IconData icon;
  final String label;
  final Color iconColor;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      onTap: onTap,
      child: Column(
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          Container(
            width: 32,
            height: 32,
            decoration: BoxDecoration(
              color: iconColor,
              borderRadius: BorderRadius.circular(8),
            ),
            child: Icon(icon, size: 16, color: AppColors.white),
          ),
          const SizedBox(height: 4),
          Text(
            label,
            textAlign: TextAlign.center,
            maxLines: 3,
            overflow: TextOverflow.ellipsis,
            style: GoogleFonts.poppins(
              fontSize: 10,
              fontWeight: FontWeight.w400,
              color: const Color(0xFF222222),
            ),
          ),
        ],
      ),
    );
  }
}

class _ClassAction extends StatelessWidget {
  const _ClassAction({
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
          Text(
            label,
            textAlign: TextAlign.center,
            maxLines: 3,
            overflow: TextOverflow.visible,
            style: GoogleFonts.poppins(
              fontSize: 11,
              fontWeight: FontWeight.w400,
              color: const Color(0xFF222222),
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
    this.routeName,
    this.onTap,
  });

  final IconData icon;
  final String label;
  final Color color;
  final String? routeName;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      button: routeName != null || onTap != null,
      label: label.replaceAll('\\n', ' '),
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap:
            onTap ??
            (routeName == null
                ? null
                : () => Navigator.pushNamed(context, routeName!)),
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
            Text(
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
          ],
        ),
      ),
    );
  }
}
