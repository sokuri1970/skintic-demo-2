const { randomUUID } = require('node:crypto');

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
        const record = {
            id: `${eventType}-${Date.now()}-${randomUUID().slice(0, 8)}`,
            event_type: eventType,
            name: body.name || null,
            email,
            gender: body.gender || null,
            age_group: body.age_group || null,
            skin_tone: body.skin_tone || null,
            skin_score: Number.isFinite(Number(body.skin_score)) ? Math.round(Number(body.skin_score)) : null,
            country: body.country || null,
            shipping_address: body.shipping_address || null,
            recommended_product: body.recommended_product || 'SKIN1004 Madagascar Centella Ampoule',
            total_usd: Number.isFinite(Number(body.total_usd)) ? Number(body.total_usd) : 0,
            order_details: body.order_details || null
        };

        const response = await fetch(`${supabaseUrl.replace(/\/$/, '')}/rest/v1/skintic_leads`, {
            method: 'POST',
            headers: {
                'apikey': supabaseKey,
                'Authorization': `Bearer ${supabaseKey}`,
                'Content-Type': 'application/json',
                'Prefer': 'return=representation'
            },
            body: JSON.stringify(record)
        });

        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
            return res.status(response.status).json({ error: data.message || 'Database insert failed' });
        }

        return res.status(200).json({ success: true, id: record.id });
    } catch (error) {
        return res.status(500).json({ error: error.message || 'Internal Server Error' });
    }
};
