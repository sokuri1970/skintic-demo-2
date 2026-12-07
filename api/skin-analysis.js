const { randomBytes } = require('node:crypto');

// Skin Analyze Pro (AILabTools). Vercel 환경변수: AILABTOOLS_API_KEY
const endpoint = 'https://www.ailabapi.com/api/portrait/analysis/skin-analysis-pro';
const SKIN_TYPES = ['Oily', 'Dry', 'Normal', 'Combination'];

// AILabTools error_detail.code 기준 사용자 안내 문구
const FACE_ERROR_MESSAGES = {
  ERROR_NO_FACE_IN_FILE: 'No face was found in the photo. Please upload a clear photo of your face.',
  ERROR_FACE_NOT_FACING_FORWARD: 'Please face the camera directly and try again.',
  ERROR_POOR_FACE_LIGHTING: 'The lighting is too dark or too bright. Please try again in even light.',
  ERROR_BLURRY_FACE: 'The photo is blurry. Please hold still and try again.',
  ERROR_LOW_RESOLUTION: 'The photo resolution is too low. Please use a higher-quality photo.',
  ERROR_HIGH_RESOLUTION: 'The photo resolution is too high. Please use a smaller photo.',
  ERROR_OBSTRUCTED_FACE: 'Part of your face is covered. Please remove anything covering your face.',
  ERROR_INCOMPLETE_FACE: 'Part of your face is outside the frame. Please keep your whole face in view.',
  ERROR_FACE_SIZE_NOT_MEET_REQUIREMENTS: 'Your face is too small in the frame. Please move closer.',
  ERROR_SMALL_FACE_SIZE: 'Your face is too small in the frame. Please move closer.',
  ERROR_FACE_COUNT_INVALID: 'Please upload a photo with only one face.',
  ERROR_POOR_FACE_QUALITY: 'The face quality is too low. Please try a clearer photo.',
  ERROR_QUALITY_SCORE_NOT_MEET_REQUIREMENTS: 'The photo quality is too low. Please try a clearer photo.',
  ERROR_FACE_UNRECOGNIZABLE: 'The face could not be recognized. Please try a clearer front-facing photo.',
  FILE_DECODING_FAILURE: 'The photo could not be read. Please upload a JPEG photo.',
  ERROR_INVALID_FILE: 'The photo could not be read. Please upload a JPEG photo.',
  ERROR_ILLEGAL_FILE: 'The photo could not be read. Please upload a JPEG photo.',
  FILE_CONTENT_NON_COMPLIANCE: 'The photo does not meet the requirements. Please try a different photo.'
};

const DEFAULT_FACE_MESSAGE = 'We could not analyze this photo. Please try a clear, well-lit, front-facing photo.';

const inRange = (value, min = 0, max = 100) =>
  typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max ? value : null;

// 응답 필드가 객체이거나 JSON 문자열일 수 있으므로 둘 다 처리합니다.
function asObject(value) {
  if (typeof value === 'string') {
    try { return JSON.parse(value); } catch { return null; }
  }
  return value && typeof value === 'object' ? value : null;
}

function readErrorCode(payload) {
  const code = payload?.error_detail?.code;
  return typeof code === 'string' ? code : '';
}

function readErrorMessage(payload) {
  return payload?.error_detail?.code_message || payload?.error_detail?.message || '';
}

function normalize(payload) {
  const result = asObject(payload?.result);
  const scores = asObject(result?.score_info);
  if (!result || !scores) return null;

  const quality = asObject(result.image_quality) || {};
  const orientation = asObject(quality.face_orientation) || {};
  const sensitivityBlock = asObject(result.sensitivity) || {};
  const skinTypeBlock = asObject(result.skin_type) || {};

  const metrics = {
    overall: inRange(scores.total_score),
    redness: inRange(sensitivityBlock.sensitivity_intensity),
    sensitivity: inRange(scores.sensitivity_score),
    moisture: inRange(scores.water_score),
    pores: inRange(scores.pores_score),
    blackhead: inRange(scores.blackhead_score),
    acne: inRange(scores.acne_score),
    wrinkle: inRange(scores.wrinkle_score),
    darkCircle: inRange(scores.dark_circle_score),
    oiliness: inRange(scores.oily_intensity_score),
    melanin: inRange(scores.melanin_score),
    rough: inRange(scores.rough_score),
    skinType: SKIN_TYPES[skinTypeBlock.skin_type] ?? null,
    imageQuality: {
      faceRatio: inRange(quality.face_ratio, 0, 1),
      hairOcclusion: inRange(quality.hair_occlusion, 0, 1),
      yaw: Number.isFinite(orientation.yaw) ? orientation.yaw : null,
      pitch: Number.isFinite(orientation.pitch) ? orientation.pitch : null,
      roll: Number.isFinite(orientation.roll) ? orientation.roll : null
    }
  };

  const hasScores = Object.entries(metrics).some(
    ([key, value]) => key !== 'imageQuality' && key !== 'skinType' && value !== null
  );
  return hasScores ? metrics : null;
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Use POST to submit a photo.' });
  }

  const encoded = req.body?.image;
  if (typeof encoded !== 'string' || encoded.length > 600000 ||
      !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
    return res.status(400).json({ error: 'Please upload a valid JPEG photo.' });
  }

  const image = Buffer.from(encoded.slice(encoded.indexOf(',') + 1), 'base64');
  if (image.length < 4 || image[0] !== 255 || image[1] !== 216 || image[2] !== 255 ||
      image.at(-2) !== 255 || image.at(-1) !== 217) {
    return res.status(400).json({ error: 'The photo could not be decoded as a JPEG.' });
  }

  if (!process.env.AILABTOOLS_API_KEY) {
    console.error('AILABTOOLS_API_KEY is not set.');
    return res.status(503).json({ error: 'Skin analysis is temporarily unavailable.' });
  }

  const boundary = 'skintic-' + randomBytes(18).toString('hex');
  const body = Buffer.concat([
    Buffer.from('--' + boundary + '\r\nContent-Disposition: form-data; name="return_maps"\r\n\r\nred_area\r\n'),
    Buffer.from('--' + boundary + '\r\nContent-Disposition: form-data; name="image"; filename="selfie.jpg"\r\nContent-Type: image/jpeg\r\n\r\n'),
    image,
    Buffer.from('\r\n--' + boundary + '--\r\n')
  ]);

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'multipart/form-data; boundary=' + boundary,
        'ailabapi-api-key': process.env.AILABTOOLS_API_KEY
      },
      body,
      signal: AbortSignal.timeout(24000)
    });

    // 응답이 JSON이 아닐 수 있으므로 텍스트로 받은 뒤 파싱합니다.
    const raw = await response.text();
    let payload = null;
    try {
      payload = raw ? JSON.parse(raw) : null;
    } catch {
      payload = null;
    }

    const errorCode = readErrorCode(payload);

    // 성공 기준: HTTP 200 이고 error_detail.code가 비어 있으며 result가 있어야 합니다.
    if (response.ok && !errorCode) {
      const metrics = normalize(payload);
      if (metrics) {
        // 사진과 응답 맵은 저장하지 않고, 점수와 촬영 품질 값만 반환합니다.
        return res.status(200).json({ metrics });
      }
      console.error('AILabTools returned no usable scores. HTTP', response.status);
      return res.status(422).json({ error: DEFAULT_FACE_MESSAGE });
    }

    console.error('AILabTools error:', response.status, errorCode || 'NO_CODE', readErrorMessage(payload).slice(0, 200));

    if (errorCode === 'ERROR_NOT_ENOUGH_CREDITS' || response.status === 402) {
      return res.status(503).json({ error: 'Skin analysis is temporarily unavailable. Please try again later.' });
    }
    if (response.status === 429 || errorCode === 'ERROR_TOO_MANY_REQUESTS' || errorCode === 'AI_SERVICE_FLOW_RESTRICTION') {
      return res.status(429).json({ error: 'Too many requests. Please wait a moment and try again.' });
    }
    if (response.status === 401 || response.status === 403) {
      return res.status(502).json({ error: 'Skin analysis service rejected our credentials. Please contact support.' });
    }
    if (FACE_ERROR_MESSAGES[errorCode]) {
      return res.status(422).json({ error: FACE_ERROR_MESSAGES[errorCode] });
    }
    if (response.status === 422) {
      return res.status(422).json({ error: DEFAULT_FACE_MESSAGE });
    }
    return res.status(502).json({ error: 'Skin analysis is temporarily unavailable. Please try again.' });
  } catch (error) {
    console.error('skin-analysis error:', error.name, error.message);
    return res.status(502).json({
      error: error.name === 'TimeoutError'
        ? 'Skin analysis timed out. Please try again.'
        : 'Skin analysis could not be reached. Please try again.'
    });
  }
};
