import 'dart:async';

import 'package:flutter/material.dart';
import '../../generated/l10n/app_localizations.dart';

import '../../models/news_item.dart';
import '../../theme/app_colors.dart';
import '../../theme/app_text_styles.dart';

class ImportantNewsMarquee extends StatefulWidget {
  const ImportantNewsMarquee({
    super.key,
    required this.items,
    this.pixelsPerSecond = 48,
    this.height = 54,
    this.horizontalPadding = 14,
    this.seamlessLoop = false,
    this.isLoading = false,
    this.hasError = false,
  });

  final List<NewsItem> items;
  final double pixelsPerSecond;
  final double height;
  final double horizontalPadding;
  final bool seamlessLoop;
  final bool isLoading;
  final bool hasError;

  @override
  State<ImportantNewsMarquee> createState() => _ImportantNewsMarqueeState();
}

class _ImportantNewsMarqueeState extends State<ImportantNewsMarquee> {
  final ScrollController _controller = ScrollController();
  Timer? _timer;
  DateTime? _lastTick;
  double? _loopExtent;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) => _start());
  }

  @override
  void didUpdateWidget(covariant ImportantNewsMarquee oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.items.length != widget.items.length ||
        oldWidget.pixelsPerSecond != widget.pixelsPerSecond ||
        oldWidget.seamlessLoop != widget.seamlessLoop) {
      _restart();
    }
  }

  void _restart() {
    _stop();
    WidgetsBinding.instance.addPostFrameCallback((_) => _start());
  }

  void _start() {
    if (!mounted) return;
    if (widget.items.isEmpty) return;
    if (_timer != null) return;
    if (!_controller.hasClients) {
      Future<void>.delayed(const Duration(milliseconds: 50), _start);
      return;
    }
    _lastTick = DateTime.now();
    _timer = Timer.periodic(const Duration(milliseconds: 16), (_) {
      if (!mounted) return;
      if (!_controller.hasClients) return;

      final now = DateTime.now();
      final dtMs = now.difference(_lastTick!).inMilliseconds;
      _lastTick = now;

      final delta = widget.pixelsPerSecond * (dtMs / 1000);
      final next = _controller.offset + delta;

      try {
        final max = _controller.position.maxScrollExtent;
        if (max <= 0) return;

        final loopExtent = _loopExtent;
        if (widget.seamlessLoop &&
            loopExtent != null &&
            loopExtent.isFinite &&
            loopExtent > 0 &&
            loopExtent <= max) {
          _controller.jumpTo(next % loopExtent);
        } else if (next >= max) {
          _controller.jumpTo(0);
        } else {
          _controller.jumpTo(next);
        }
      } catch (_) {
        // Ignore scroll operations during teardown or when the scroll position becomes inactive.
      }
    });
  }

  void _stop() {
    _timer?.cancel();
    _timer = null;
    _lastTick = null;
  }

  @override
  void dispose() {
    _stop();
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    if (widget.items.isEmpty) {
      return Container(
        height: widget.height,
        padding: EdgeInsets.symmetric(horizontal: widget.horizontalPadding),
        alignment: Alignment.center,
        decoration: BoxDecoration(
          color: const Color(0xFFF4F4F4),
          borderRadius: BorderRadius.zero,
          border: const Border.symmetric(
            horizontal: BorderSide(color: Color(0xFFDCDCDC), width: 0.5),
          ),
        ),
        child: Text(
          widget.isLoading
              ? 'Loading news...'
              : widget.hasError
              ? 'Unable to load news.'
              : AppLocalizations.of(context).noNewsAvailable,
          style: AppTextStyles.body,
          textAlign: TextAlign.center,
        ),
      );
    }

    final loopExtent = widget.seamlessLoop ? _measureLoopExtent(context) : null;
    _loopExtent = loopExtent;
    final viewportWidth = MediaQuery.sizeOf(context).width;
    final repeatCount =
        loopExtent != null &&
            loopExtent.isFinite &&
            loopExtent > 0 &&
            viewportWidth.isFinite
        ? ((viewportWidth / loopExtent).ceil() + 2).clamp(20, 1000000).toInt()
        : 20;

    return SizedBox(
      height: widget.height,
      child: ClipRRect(
        borderRadius: BorderRadius.zero,
        child: DecoratedBox(
          decoration: BoxDecoration(
            color: const Color(0xFFF4F4F4),
            borderRadius: BorderRadius.zero,
            border: const Border.symmetric(
              horizontal: BorderSide(color: Color(0xFFDCDCDC), width: 0.5),
            ),
          ),
          child: ScrollConfiguration(
            behavior: ScrollConfiguration.of(
              context,
            ).copyWith(scrollbars: false),
            child: ListView.separated(
              controller: _controller,
              scrollDirection: Axis.horizontal,
              physics: const NeverScrollableScrollPhysics(),
              padding: EdgeInsets.symmetric(
                horizontal: widget.horizontalPadding,
                vertical: 4,
              ),
              itemBuilder: (context, index) {
                final item = widget.items[index % widget.items.length];
                return Center(
                  child: Text(
                    item.title,
                    style: AppTextStyles.subtitle,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                );
              },
              separatorBuilder: (context, index) {
                return Container(
                  width: 14,
                  alignment: Alignment.center,
                  child: Container(
                    width: 6,
                    height: 6,
                    decoration: const BoxDecoration(
                      color: AppColors.divider,
                      shape: BoxShape.circle,
                    ),
                  ),
                );
              },
              itemCount: widget.items.length * repeatCount,
            ),
          ),
        ),
      ),
    );
  }

  double _measureLoopExtent(BuildContext context) {
    final textDirection = Directionality.of(context);
    final textScaler = MediaQuery.textScalerOf(context);
    var extent = widget.items.length * 14.0;

    for (final item in widget.items) {
      final painter = TextPainter(
        text: TextSpan(text: item.title, style: AppTextStyles.subtitle),
        maxLines: 1,
        textDirection: textDirection,
        textScaler: textScaler,
      )..layout();
      extent += painter.width;
      painter.dispose();
    }

    return extent;
  }
}
