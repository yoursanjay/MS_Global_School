function createSplashRouter({
  express,
  requireAdmin,
  getMainPageDocument,
  buildDefaultDocument,
  upsertMainPageDocument,
}) {
  const router = express.Router();

  router.get('/', requireAdmin, async (_req, res) => {
    try {
      const current = (await getMainPageDocument()) || buildDefaultDocument();
      const defaults = buildDefaultDocument();
      return res.json({
        splashScreen: current.splashScreen || defaults.splashScreen,
      });
    } catch (error) {
      console.error(
        'GET /api/mainpage-info/splash failed:',
        error instanceof Error ? error.name : 'Unknown error',
      );
      return res.status(500).json({
        message: 'Unable to load splash screen configuration.',
      });
    }
  });

  router.put('/', requireAdmin, async (req, res) => {
    try {
      if (Object.prototype.hasOwnProperty.call(req.body || {}, 'sinceYear')) {
        const sinceYear = String(req.body.sinceYear ?? '').trim();
        if (sinceYear !== '') {
          const year = Number(sinceYear);
          const currentYear = new Date().getFullYear();
          if (
            !/^\d{4}$/.test(sinceYear) ||
            !Number.isInteger(year) ||
            year < 1000 ||
            year > currentYear
          ) {
            return res.status(400).json({
              message: 'Since must be a valid year.',
            });
          }
        }
      }
      const current = (await getMainPageDocument()) || buildDefaultDocument();
      const updated = await upsertMainPageDocument({
        ...current,
        splashScreen: {
          ...(current.splashScreen || {}),
          ...(req.body || {}),
        },
      });
      return res.json(updated);
    } catch (error) {
      console.error(
        'PUT /api/mainpage-info/splash failed:',
        error instanceof Error ? error.name : 'Unknown error',
      );
      return res.status(500).json({
        message: 'Unable to save changes. Please try again.',
      });
    }
  });

  return router;
}

module.exports = { createSplashRouter };
