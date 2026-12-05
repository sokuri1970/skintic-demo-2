const { randomBytes } = require('node:crypto');

// Vercel environment: AILABTOOLS_API_KEY (Skin Analyze Pro access).
const endpoint = 'https://www.ailabapi.com/api/portrait/analysis/skin-analysis-pro';
const score = value => typeof value === 'number' && value >= 0 && value <= 100 ? value : null;

function normalize(payload) {
  const result = payload.result ?? payload.data?.result;
  const scores = result?.score_info;
  if (!scores) return null;
  const metrics = {
    redness: score(result.sensitivity?.sensitivity_intensity),
    sensitivity: score(scores.sensitivity_score),
    moisture: score(scores.water_score),
    pores: score(scores.pores_score),
    overall: score(scores.total_score),
    skinType: ['Oily', 'Dry', 'Normal', 'Combination'][result.skin_type?.skin_type] ?? null
  };
  return Object.values(metrics).some(value => value !== null) ? metrics : null;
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
    return res.status(503).json({ error: 'The AILabTools API key is missing.' });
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
    if ([401, 403, 429].includes(response.status)) {
      return res.status(502).json({ error: 'AILabTools rejected the credentials or reached its quota.' });
    }

    
   if (!response.ok) {
  const errDetail = await response.json().catch(() => ({}));
  const msg = errDetail.error_detail?.status_message || errDetail.error_msg || errDetail.message || JSON.stringify(errDetail).slice(0, 120);
  return res.status(502).json({ error: `AILabTools HTTP ${response.status}: ${msg}` });
}


    
    const payload = await response.json();
    const code = payload.error_code;
    const failed = code != null && String(code) !== '0';
    const metrics = failed ? null : normalize(payload);
    if (!metrics) {
      const safeCode = /^\d{1,8}$/.test(String(code)) ? ' (code ' + code + ')' : '';
      return res.status(422).json({ error: 'AILabTools returned no usable skin scores' + safeCode + '. Try a clear, well-lit front-facing photo.' });
    }
    // Return only the scores. The response map and the input photo are never persisted.
    return res.status(200).json({ metrics });
  } catch (error) {
    return res.status(502).json({ error: error.name === 'TimeoutError' ?
      'AILabTools timed out. Please try again.' : 'AILabTools could not be reached. Please try again.' });
  }
};
