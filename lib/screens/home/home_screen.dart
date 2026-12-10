import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:provider/provider.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../models/news_item.dart';
import '../../models/school_info.dart';
import '../../services/app_state.dart';
import '../../services/dummy_data_service.dart';
import '../../services/school_config_service.dart';
import '../../theme/app_colors.dart';
import '../../theme/app_text_styles.dart';
import '../../utils/safe_image_helper.dart';
import '../../widgets/buttons/primary_button.dart';
import '../../widgets/buttons/secondary_button.dart';
import '../../widgets/cards/important_news_marquee.dart';

/// Home tab screen containing school highlights and quick actions.
class HomeScreen extends StatelessWidget {
  const HomeScreen({super.key});

  Future<void> _openWebsite(String url) async {
    final uri = Uri.tryParse(url.trim());
    if (uri == null || (!uri.hasScheme && !uri.host.isNotEmpty)) return;
    await launchUrl(uri, mode: LaunchMode.externalApplication);
  }

  Widget _posterUnavailable() {
    return Container(
      color: AppColors.divider,
      child: Center(
        child: Text(
          'School poster is currently unavailable.',
          style: AppTextStyles.subtitle.copyWith(color: AppColors.hintText),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return CustomScrollView(
      slivers: [
        SliverToBoxAdapter(
          child: SizedBox(
            width: double.infinity,
            height: 220,
            child: SafeImageHelper.buildImage(
              source: context.watch<SchoolConfigService>().posterDisplaySource,
              fit: BoxFit.cover,
              cacheWidth:
                  (MediaQuery.sizeOf(context).width *
                          MediaQuery.devicePixelRatioOf(context))
                      .round(),
              cacheHeight: (220 * MediaQuery.devicePixelRatioOf(context))
                  .round(),
              placeholder: Container(
                color: AppColors.divider,
                child: const Center(child: CircularProgressIndicator()),
              ),
              fallback: _posterUnavailable(),
            ),
          ),
        ),
        const SliverToBoxAdapter(child: SizedBox(height: 16)),
        SliverToBoxAdapter(
          child: FutureBuilder<SchoolInfo>(
            future: DummyDataService.getSchoolInfo(),
            builder: (context, snapshot) {
              final info = snapshot.data;
              final config = context.watch<SchoolConfigService>();
              final isLoggedIn = context.watch<AppState>().isLoggedIn;
              final displayName = config.schoolName.isNotEmpty
                  ? config.schoolName
                  : (info?.name ?? '');
              final displayQuote = config.quote.isNotEmpty
                  ? config.quote
                  : (info?.quote ?? '');
              final displayWelcome = config.welcome.isNotEmpty
                  ? config.welcome
                  : '';
              final website = config.websiteUrl.isNotEmpty
                  ? config.websiteUrl
                  : (info?.websiteUrl ?? '');

              return Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 16),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        if (displayName.trim().isNotEmpty) ...[
                          Text(
                            displayName,
                            style: AppTextStyles.sectionTitle,
                            textAlign: TextAlign.center,
                          ),
                          const SizedBox(height: 8),
                        ],
                        if (displayQuote.trim().isNotEmpty) ...[
                          Text(
                            displayQuote,
                            style: GoogleFonts.poppins(
                              fontSize: 14,
                              fontWeight: FontWeight.w400,
                              color: const Color(0xFF616161),
                            ),
                            textAlign: TextAlign.center,
                            maxLines: 3,
                          ),
                          const SizedBox(height: 12),
                        ],
                      ],
                    ),
                  ),
                  ImportantNewsMarquee(
                    items: config.runningItems
                        .map((item) => NewsItem(title: item, description: ''))
                        .toList(),
                    height: 30,
                    horizontalPadding: 0,
                    seamlessLoop: true,
                    isLoading: config.isRunningContentLoading,
                    hasError: config.hasRunningContentLoadError,
                  ),
                  Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 16),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        if (displayWelcome.trim().isNotEmpty) ...[
                          const SizedBox(height: 12),
                          Text(
                            displayWelcome,
                            style: AppTextStyles.subtitle,
                            textAlign: TextAlign.center,
                          ),
                        ],
                        if (!isLoggedIn) ...[
                          const SizedBox(height: 12),
                          PrimaryButton(
                            label: 'Sign In',
                            onPressed: () =>
                                context.read<AppState>().setBottomNavIndex(4),
                          ),
                        ],
                        const SizedBox(height: 12),
                        SecondaryButton(
                          label: 'School Website',
                          onPressed: website.isNotEmpty
                              ? () => _openWebsite(website)
                              : null,
                        ),
                      ],
                    ),
                  ),
                ],
              );
            },
          ),
        ),
        const SliverToBoxAdapter(child: SizedBox(height: 18)),
        Consumer<SchoolConfigService>(
          builder: (context, config, child) {
            final sections = config.homeContent;
            return SliverList(
              delegate: SliverChildBuilderDelegate((context, index) {
                if (index.isOdd) return const SizedBox(height: 14);
                final section = sections[index ~/ 2];
                return Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 16),
                  child: _NewsNote(
                    title: section.title.isNotEmpty
                        ? section.title
                        : section.name,
                    body: section.description,
                    imageData: section.photoBase64,
                  ),
                );
              }, childCount: sections.length * 2),
            );
          },
        ),
        const SliverToBoxAdapter(child: SizedBox(height: 16)),
      ],
    );
  }
}

class _NewsNote extends StatelessWidget {
  const _NewsNote({
    required this.title,
    required this.body,
    this.imageData = '',
  });

  final String title;
  final String body;
  final String imageData;

  Widget _buildImage(BuildContext context, String imageData) {
    final trimmed = imageData.trim();
    if (trimmed.isEmpty) return const SizedBox.shrink();

    final pixelRatio = MediaQuery.devicePixelRatioOf(context);
    final imageWidth = (MediaQuery.sizeOf(context).width * pixelRatio).round();
    return Container(
      height: 180,
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(8),
        border: Border.all(color: AppColors.divider),
      ),
      clipBehavior: Clip.hardEdge,
      child: SafeImageHelper.buildImage(
        source: trimmed,
        fit: BoxFit.cover,
        cacheWidth: imageWidth,
        cacheHeight: (180 * pixelRatio).round(),
        placeholder: Container(color: AppColors.divider),
        fallback: Container(
          color: AppColors.divider,
          child: const Center(
            child: Icon(Icons.broken_image, color: AppColors.hintText),
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        if (imageData.isNotEmpty) ...[
          _buildImage(context, imageData),
          const SizedBox(height: 8),
        ],
        Text(
          title,
          style: AppTextStyles.subtitle.copyWith(fontWeight: FontWeight.w600),
          softWrap: true,
          overflow: TextOverflow.clip,
        ),
        const SizedBox(height: 6),
        Text(
          body,
          style: AppTextStyles.body,
          softWrap: true,
          overflow: TextOverflow.clip,
        ),
      ],
    );
  }
}
