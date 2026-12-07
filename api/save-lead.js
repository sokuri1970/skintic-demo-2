const { randomUUID } = require('node:crypto');

const PAYPAL_BASES = {
    sandbox: 'https://api-m.sandbox.paypal.com',
    live: 'https://api-m.paypal.com'
};

function currentPaymentEnv() {
    return process.env.PAYPAL_ENV === 'live' ? 'live' : 'sandbox';
}

function paypalBase() {
    return PAYPAL_BASES[currentPaymentEnv()];
}

async function getPayPalAccessToken() {
    const clientId = process.env.PAYPAL_CLIENT_ID;
    const clientSecret = process.env.PAYPAL_CLIENT_SECRET;
    if (!clientId || !clientSecret) {
        throw Object.assign(new Error('PayPal environment variables are missing.'), { httpStatus: 500, publicMessage: 'Server payment configuration is missing.' });
    }

    const response = await fetch(`${paypalBase()}/v1/oauth2/token`, {
        method: 'POST',
        headers: {
            'Authorization': 'Basic ' + Buffer.from(`${clientId}:${clientSecret}`).toString('base64'),
            'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: 'grant_type=client_credentials',
        signal: AbortSignal.timeout(10000)
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.access_token) {
        throw Object.assign(new Error(`PayPal auth failed: HTTP ${response.status}`), { httpStatus: 502, publicMessage: 'Payment verification is unavailable. Please try again.' });
    }
    return data.access_token;
}

async function verifyPayPalOrder(orderId) {
    const token = await getPayPalAccessToken();

    const response = await fetch(`${paypalBase()}/v2/checkout/orders/${encodeURIComponent(orderId)}`, {
        headers: { 'Authorization': `Bearer ${token}` },
        signal: AbortSignal.timeout(10000)
    });

    if (response.status === 404) {
        throw Object.assign(new Error('PayPal order not found.'), { httpStatus: 400, publicMessage: 'Invalid PayPal order.' });
    }
    if (!response.ok) {
        throw Object.assign(new Error(`PayPal order lookup failed: HTTP ${response.status}`), { httpStatus: 502, publicMessage: 'Payment verification is unavailable. Please try again.' });
    }

    const order = await response.json();
    const capture = order.purchase_units?.[0]?.payments?.captures?.[0];

    if (order.status !== 'COMPLETED' || !capture || capture.status !== 'COMPLETED') {
        throw Object.assign(new Error(`PayPal order not completed: ${order.status}`), { httpStatus: 400, publicMessage: 'Payment is not completed.' });
    }

    const currency = capture.amount?.currency_code;
    const value = Number(capture.amount?.value);
    if (currency !== 'USD' || !Number.isFinite(value) || value <= 0) {
        throw Object.assign(new Error('Unexpected PayPal currency or amount.'), { httpStatus: 400, publicMessage: 'Payment amount could not be verified.' });
    }

    return { value };
}

const clip = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : null);

function cleanAddress(addr) {
    if (!addr || typeof addr !== 'object') return null;
    return { address: clip(addr.address, 300), country: clip(addr.country, 60) };
}

module.exports = async function handler(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method !== 'POST') {
        return res.status(405).json({ error: 'Method Not Allowed' });
    }

    const supabaseUrl = process.env.SUPABASE_URL;
    const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!supabaseUrl || !supabaseKey) {
        return res.status(500).json({ error: 'Supabase environment variables are missing.' });
    }

    try {
        const body = req.body || {};
        const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
        if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            return res.status(400).json({ error: 'Valid email is required.' });
        }

        const eventType = body.event_type === 'order' ? 'order' : 'lead';
        const skinScore = body.skin_score == null || body.skin_score === '' ? NaN : Number(body.skin_score);
        let record;

        if (eventType === 'order') {
            const paypalOrderId = body.order_details?.paypal_order_id;
            if (typeof paypalOrderId !== 'string' || !/^[A-Za-z0-9]{8,40}$/.test(paypalOrderId)) {
                return res.status(400).json({ error: 'Valid PayPal order ID is required.' });
            }

            let verified;
            try {
                verified = await verifyPayPalOrder(paypalOrderId);
            } catch (err) {
                console.error('PayPal verification failed:', paypalOrderId, err.message);
                return res.status(err.httpStatus || 502).json({ error: err.publicMessage || 'Payment verification failed.' });
            }

            const items = Array.isArray(body.order_details?.items)
                ? body.order_details.items.slice(0, 20).map(item => ({
                    name: clip(item?.name, 150),
                    price: Number.isFinite(Number(item?.price)) ? Number(item.price) : 0
                }))
                : null;

            record = {
                id: `order-${paypalOrderId}`,
                event_type: 'order',
                payment_env: currentPaymentEnv(),
                name: clip(body.name, 100),
                email,
                gender: clip(body.gender, 20),
                age_group: clip(body.age_group, 20),
                skin_tone: clip(body.skin_tone, 20),
                skin_score: Number.isFinite(skinScore) ? Math.round(skinScore) : null,
                country: clip(body.country, 60),
                shipping_address: cleanAddress(body.shipping_address),
                recommended_product: clip(body.recommended_product, 300),
                total_usd: verified.value,
                order_details: { paypal_order_id: paypalOrderId, items, status: 'COMPLETED', currency: 'USD' }
            };
        } else {
            record = {
                id: `lead-${Date.now()}-${randomUUID().slice(0, 8)}`,
                event_type: 'lead',
                payment_env: null,
                name: clip(body.name, 100),
                email,
                gender: clip(body.gender, 20),
                age_group: clip(body.age_group, 20),
                skin_tone: clip(body.skin_tone, 20),
                skin_score: Number.isFinite(skinScore) ? Math.round(skinScore) : null,
                country: clip(body.country, 60),
                shipping_address: null,
                recommended_product: clip(body.recommended_product, 300) || 'SKIN1004 Madagascar Centella Ampoule',
                total_usd: 0,
                order_details: null
            };
        }

        const response = await fetch(`${supabaseUrl.replace(/\/$/, '')}/rest/v1/skintic_leads`, {
            method: 'POST',
            headers: {
                'apikey': supabaseKey,
                'Authorization': `Bearer ${supabaseKey}`,
                'Content-Type': 'application/json',
                'Prefer': 'return=representation'
            },
            body: JSON.stringify(record),
            signal: AbortSignal.timeout(10000)
        });

        if (response.status === 409 && eventType === 'order') {
            return res.status(200).json({ success: true, duplicate: true, id: record.id });
        }

        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
            console.error('Supabase insert failed:', response.status, data.message);
            return res.status(response.status).json({ error: 'Database insert failed' });
        }

        return res.status(200).json({ success: true, id: record.id });
    } catch (error) {
        console.error('save-lead error:', error.message);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};
