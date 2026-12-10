'use strict';

function createMainPageInfoCacheMiddleware() {
  return (req, res, next) => {
    if (req.method !== 'GET') return next();

    res.setHeader('Cache-Control', 'private, no-store');

    // Express creates an ETag while preparing res.json(). Remove it immediately
    // before the response is committed so role-dependent representations cannot
    // participate in conditional cache validation for this endpoint.
    const originalEnd = res.end;
    res.end = function endWithoutMainPageEtag(...args) {
      res.removeHeader('ETag');
      return originalEnd.apply(this, args);
    };

    return next();
  };
}

function filterMainPageInfoForUser(doc, auth) {
  if (String(auth?.userId ?? '').trim()) return doc;

  const visible = { ...doc };
  delete visible.gradePage;
  if (visible.schoolContent && typeof visible.schoolContent === 'object') {
    visible.schoolContent = { ...visible.schoolContent };
    delete visible.schoolContent.gradePage;
  }
  return visible;
}

// The admin-only gradePage is the school's curated public achievements source.
function projectPublicAchievements(gradePage) {
  const page = gradePage && typeof gradePage === 'object' && !Array.isArray(gradePage)
    ? gradePage
    : {};
  const projectFields = (record, fields) => {
    if (!record || typeof record !== 'object' || Array.isArray(record)) return null;
    return Object.fromEntries(
      fields
        .filter((field) => typeof record[field] === 'string')
        .map((field) => [field, record[field]]),
    );
  };
  const projectStudents = (group) => ({
    students: Array.isArray(group?.students)
      ? group.students
          .map((record) => projectFields(record, ['photo', 'studentName', 'marks', 'imageFit']))
          .filter(Boolean)
      : [],
  });

  return {
    grade10: projectStudents(page.grade10),
    grade12: projectStudents(page.grade12),
    sportsAchievements: Array.isArray(page.sportsAchievements)
      ? page.sportsAchievements
          .map((record) => projectFields(record, ['image', 'studentName', 'achievementDescription']))
          .filter(Boolean)
      : [],
  };
}

module.exports = {
  createMainPageInfoCacheMiddleware,
  filterMainPageInfoForUser,
  projectPublicAchievements,
};
