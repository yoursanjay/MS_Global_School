'use strict';

const { createHash } = require('node:crypto');
const { parseBase64Image } = require('./image_optimizer');
const { normalizeImageReference } = require('./main_page_info_normalization');

const LARGE_PHOTO_CHARACTERS = 32 * 1024;
const PROFILE_PHOTO_FIELDS = ['founder', 'secretary', 'headmaster'];
const LEGACY_IMAGE_HOSTS = new Set(['school-app-1uep.onrender.com']);
const GRIDFS_OBJECT_ID_PATTERN = /^[a-f0-9]{24}$/i;
const LEGACY_IMAGE_PATH_PREFIXES = ['/api/images/', '/api/mainpage-info/image/', '/uploads/'];

function photoString(input) {
  return {
    $convert: {
      input,
      to: 'string',
      onError: '',
      onNull: '',
    },
  };
}

function isLargeBase64Image(input) {
  return {
    $let: {
      vars: { value: photoString(input) },
      in: {
        $and: [
          { $gt: [{ $strLenBytes: '$$value' }, LARGE_PHOTO_CHARACTERS] },
          {
            $regexMatch: {
              input: '$$value',
              regex: '^(?:data:image/[A-Za-z0-9.+-]+;base64,)?[A-Za-z0-9+/\\r\\n]+={0,2}$',
            },
          },
        ],
      },
    },
  };
}

function withoutLargeBase64Image(input) {
  return {
    $let: {
      vars: { value: input },
      in: { $cond: [isLargeBase64Image('$$value'), '', '$$value'] },
    },
  };
}

function createMainPageInfoResponsePipeline() {
  const metadataStage = {
    _imageMetadata: {
      founder: isLargeBase64Image('$schoolContent.founder.photo'),
      secretary: isLargeBase64Image('$schoolContent.secretary.photo'),
      headmaster: isLargeBase64Image('$schoolContent.headmaster.photo'),
      members: {
        $cond: [
          { $isArray: '$schoolContent.members' },
          {
            $map: {
              input: '$schoolContent.members',
              as: 'member',
              in: {
                $cond: [
                  { $eq: [{ $type: '$$member' }, 'object'] },
                  isLargeBase64Image('$$member.photo'),
                  false,
                ],
              },
            },
          },
          [],
        ],
      },
    },
  };

  const cleanPhotoStage = {
    'schoolContent.founder.photo': withoutLargeBase64Image('$schoolContent.founder.photo'),
    'schoolContent.secretary.photo': withoutLargeBase64Image('$schoolContent.secretary.photo'),
    'schoolContent.headmaster.photo': withoutLargeBase64Image('$schoolContent.headmaster.photo'),
    'schoolContent.members': {
      $cond: [
        { $isArray: '$schoolContent.members' },
        {
          $map: {
            input: '$schoolContent.members',
            as: 'member',
            in: {
              $cond: [
                { $eq: [{ $type: '$$member' }, 'object'] },
                {
                  $mergeObjects: [
                    '$$member',
                    { photo: withoutLargeBase64Image('$$member.photo') },
                  ],
                },
                '$$member',
              ],
            },
          },
        },
        '$schoolContent.members',
      ],
    },
  };

  return [{ $limit: 1 }, { $set: metadataStage }, { $set: cleanPhotoStage }];
}

function imageVersionToken(updatedAt) {
  return createHash('sha256')
    .update(String(updatedAt ?? 'unversioned'))
    .digest('hex')
    .slice(0, 24);
}

function mainPageImageUrl(baseUrl, key, updatedAt) {
  return `${baseUrl}/${key}?v=${imageVersionToken(updatedAt)}`;
}

function externalizeLargeSchoolPhotos(document, imageBaseUrl) {
  if (!document || typeof document !== 'object') return document;

  const result = { ...document };
  const metadata = result._imageMetadata || {};
  delete result._imageMetadata;

  if (!result.schoolContent || typeof result.schoolContent !== 'object') return result;
  const schoolContent = { ...result.schoolContent };
  result.schoolContent = schoolContent;

  for (const field of PROFILE_PHOTO_FIELDS) {
    const profile = schoolContent[field];
    if (metadata[field] === true && profile && typeof profile === 'object') {
      schoolContent[field] = {
        ...profile,
        photo: mainPageImageUrl(imageBaseUrl, field, result.updatedAt),
      };
    } else if (profile && typeof profile === 'object' &&
        getMainPageInfoImageKey(profile.photo, imageBaseUrl)) {
      schoolContent[field] = { ...profile, photo: '' };
    }
  }

  if (Array.isArray(schoolContent.members)) {
    schoolContent.members = schoolContent.members.map((member, index) => {
      if (!member || typeof member !== 'object') {
        return member;
      }
      if (metadata.members?.[index] === true) {
        return {
          ...member,
          photo: mainPageImageUrl(imageBaseUrl, `member-${index}`, result.updatedAt),
        };
      }
      return getMainPageInfoImageKey(member.photo, imageBaseUrl)
        ? { ...member, photo: '' }
        : member;
    });
  }

  return result;
}

function getMainPageInfoImageField(key) {
  if (PROFILE_PHOTO_FIELDS.includes(key)) {
    return {
      projection: { [`schoolContent.${key}.photo`]: 1, updatedAt: 1 },
      getValue: (document) => document.schoolContent?.[key]?.photo,
    };
  }

  const memberMatch = String(key).match(/^member-(0|[1-9]\d*)$/);
  if (!memberMatch) return null;
  const index = Number(memberMatch[1]);
  if (!Number.isSafeInteger(index) || index > 10000) return null;

  return {
    projection: { 'schoolContent.members': { $slice: [index, 1] }, updatedAt: 1 },
    getValue: (document) => document.schoolContent?.members?.[0]?.photo,
  };
}

function getMainPageInfoImageKey(value, imageBaseUrl) {
  if (typeof value !== 'string' || !value.trim()) return null;

  try {
    const base = new URL(imageBaseUrl);
    const url = new URL(value, base.origin);
    const prefix = `${base.pathname.replace(/\/+$/, '')}/`;
    if (url.origin !== base.origin || !url.pathname.startsWith(prefix)) {
      return null;
    }

    const key = decodeURIComponent(url.pathname.slice(prefix.length));
    return getMainPageInfoImageField(key) ? key : null;
  } catch {
    return null;
  }
}

function getMainPageInfoImageGridFsId(value, imageBaseUrl) {
  if (
    value &&
    value._bsontype === 'ObjectId' &&
    typeof value.toHexString === 'function'
  ) {
    return value.toHexString();
  }
  if (typeof value !== 'string') return null;

  const reference = value.trim();
  if (GRIDFS_OBJECT_ID_PATTERN.test(reference)) return reference;

  try {
    const base = new URL(imageBaseUrl);
    const url = new URL(reference, base.origin);
    if (
      url.origin !== base.origin &&
      !LEGACY_IMAGE_HOSTS.has(url.hostname.toLowerCase())
    ) {
      return null;
    }

    const match = url.pathname.match(/^\/api\/images\/([a-f0-9]{24})$/i);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

function rebaseLegacyBackendImageReferences(document, imageBaseUrl) {
  if (!document || typeof document !== 'object') return document;

  let currentOrigin;
  try {
    currentOrigin = new URL(imageBaseUrl).origin;
  } catch {
    return document;
  }

  const visit = (value) => {
    if (typeof value === 'string') {
      try {
        const url = new URL(value);
        if (
          !LEGACY_IMAGE_HOSTS.has(url.hostname.toLowerCase()) ||
          !LEGACY_IMAGE_PATH_PREFIXES.some((prefix) => url.pathname.startsWith(prefix))
        ) {
          return value;
        }
        const target = new URL(currentOrigin);
        url.protocol = target.protocol;
        url.host = target.host;
        return url.toString();
      } catch {
        return value;
      }
    }
    if (Array.isArray(value)) return value.map(visit);
    if (!value || typeof value !== 'object') return value;

    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return value;
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [key, visit(child)]),
    );
  };

  return visit(document);
}

function storedPhotoForImageKey(schoolContent, key, memberId) {
  if (PROFILE_PHOTO_FIELDS.includes(key)) {
    return schoolContent?.[key]?.photo;
  }

  const memberMatch = key.match(/^member-(0|[1-9]\d*)$/);
  if (!memberMatch) return undefined;
  if (typeof memberId === 'string' && memberId.trim()) {
    const members = Array.isArray(schoolContent?.members)
      ? schoolContent.members
      : [];
    const matchingMember = members.find((member) =>
      member && typeof member === 'object' &&
      String(member.id ?? member._id ?? '').trim() === memberId.trim(),
    );
    return matchingMember?.photo;
  }
  return schoolContent?.members?.[Number(memberMatch[1])]?.photo;
}

function preserveStoredProfilePhotos(nextSchoolContent, existingSchoolContent, imageBaseUrl) {
  if (!nextSchoolContent || typeof nextSchoolContent !== 'object') {
    return nextSchoolContent;
  }

  const preservedPhoto = (key, memberId = '') => {
    const photo = storedPhotoForImageKey(existingSchoolContent, key, memberId);
    return getMainPageInfoImageKey(photo, imageBaseUrl) ? '' : photo ?? '';
  };
  const result = { ...nextSchoolContent };
  for (const key of PROFILE_PHOTO_FIELDS) {
    const profile = result[key];
    if (!profile || typeof profile !== 'object') continue;

    const imageKey = getMainPageInfoImageKey(profile.photo, imageBaseUrl);
    if (!imageKey) continue;

    result[key] = {
      ...profile,
      photo: preservedPhoto(imageKey),
    };
  }

  if (Array.isArray(result.members)) {
    result.members = result.members.map((member) => {
      if (!member || typeof member !== 'object') return member;
      const imageKey = getMainPageInfoImageKey(member.photo, imageBaseUrl);
      if (!imageKey) return member;
      return {
        ...member,
        photo: preservedPhoto(
          imageKey,
          typeof member.id === 'string' ? member.id : '',
        ),
      };
    });
  }

  return result;
}

function parseMainPageInfoImage(document, key) {
  const field = getMainPageInfoImageField(key);
  if (!field || !document || typeof document !== 'object') return null;
  return parseBase64Image(normalizeImageReference(field.getValue(document)));
}

module.exports = {
  createMainPageInfoResponsePipeline,
  externalizeLargeSchoolPhotos,
  getMainPageInfoImageField,
  getMainPageInfoImageGridFsId,
  getMainPageInfoImageKey,
  imageVersionToken,
  mainPageImageUrl,
  parseMainPageInfoImage,
  preserveStoredProfilePhotos,
  rebaseLegacyBackendImageReferences,
};
