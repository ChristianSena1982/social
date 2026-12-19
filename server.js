require('dotenv').config();
const express = require('express');
const cron = require('node-cron');
const fs = require('fs');
const path = require('path');

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const DB_FILE = path.join(__dirname, 'posts.json');
if (!fs.existsSync(DB_FILE)) fs.writeFileSync(DB_FILE, JSON.stringify([], null, 2));

const readPosts = () => JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
const savePosts = (posts) => fs.writeFileSync(DB_FILE, JSON.stringify(posts, null, 2));

// 1. Generatore Testi AI (Groq o Gemini)
app.post('/api/generate-text', async (req, res) => {
  const { topic, provider = 'groq', tone = 'professionale', platform = 'Facebook' } = req.body;
  if (!topic) return res.status(400).json({ error: 'Inserisci un argomento.' });

  const prompt = `Scrivi un post efficace per ${platform} con tono ${tone} sull'argomento: "${topic}". Aggiungi 4 hashtag pertinenti in italiano alla fine. Rispondi solo con il testo del post.`;

  try {
    if (provider === 'groq') {
      if (!process.env.GROQ_API_KEY) throw new Error('GROQ_API_KEY mancante nel file .env');
      const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${process.env.GROQ_API_KEY}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          model: 'llama-3.1-8b-instant',
          messages: [{ role: 'user', content: prompt }]
        })
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error?.message || 'Errore Groq API');
      return res.json({ text: data.choices[0].message.content.trim() });
    }

    if (provider === 'gemini') {
      if (!process.env.GEMINI_API_KEY) throw new Error('GEMINI_API_KEY mancante nel file .env');
      const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${process.env.GEMINI_API_KEY}`;
      const r = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }]
        })
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error?.message || 'Errore Gemini API');
      return res.json({ text: data.candidates[0].content.parts[0].text.trim() });
    }

    res.status(400).json({ error: 'Provider non valido' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 2. Generatore Immagini Gratuito (Pollinations.ai - zero API key)
app.post('/api/generate-image', (req, res) => {
  const { prompt } = req.body;
  if (!prompt) return res.status(400).json({ error: 'Inserisci una descrizione o argomento.' });
  const encoded = encodeURIComponent(`${prompt}, high quality, social media graphic`);
  const imageUrl = `https://image.pollinations.ai/prompt/${encoded}?width=1024&height=1024&nologo=true&seed=${Date.now()}`;
  res.json({ imageUrl });
});

// 3. Funzione reale di pubblicazione su Pagina Facebook
async function publishToFacebook(message, imageUrl) {
  const pageId = process.env.FB_PAGE_ID;
  const token = process.env.FB_PAGE_ACCESS_TOKEN;

  if (!pageId || !token) {
    throw new Error('FB_PAGE_ID o FB_PAGE_ACCESS_TOKEN mancanti nel file .env');
  }

  let endpoint = `https://graph.facebook.com/v21.0/${pageId}/feed`;
  let body = { message, access_token: token };

  if (imageUrl) {
    endpoint = `https://graph.facebook.com/v21.0/${pageId}/photos`;
    body = { url: imageUrl, caption: message, access_token: token };
  }

  const r = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const data = await r.json();
  if (!r.ok) throw new Error(data.error?.message || 'Errore Facebook Graph API');
  return data;
}

// 4. Pubblica subito o programma un post
app.post('/api/posts', async (req, res) => {
  const { message, imageUrl, scheduledAt, publishNow } = req.body;
  if (!message) return res.status(400).json({ error: 'Il testo del post non può essere vuoto.' });

  const posts = readPosts();
  const post = {
    id: Date.now().toString(),
    message,
    imageUrl: imageUrl || '',
    scheduledAt: scheduledAt || null,
    status: 'scheduled',
    createdAt: new Date().toISOString()
  };

  try {
    if (publishNow) {
      const fbRes = await publishToFacebook(message, imageUrl);
      post.status = 'published';
      post.fbPostId = fbRes.id || fbRes.post_id;
    }
    posts.unshift(post);
    savePosts(posts);
    res.json({ ok: true, post });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/posts', (req, res) => {
  res.json(readPosts());
});

// 5. Automazione reale: controlla ogni minuto se ci sono post da pubblicare
cron.schedule('* * * * *', async () => {
  const posts = readPosts();
  const now = new Date();
  let changed = false;

  for (const post of posts) {
    if (post.status === 'scheduled' && post.scheduledAt && new Date(post.scheduledAt) <= now) {
      try {
        const fbRes = await publishToFacebook(post.message, post.imageUrl);
        post.status = 'published';
        post.fbPostId = fbRes.id || fbRes.post_id;
        console.log(`[CRON] Pubblicato su FB: ${post.id}`);
      } catch (err) {
        post.status = 'error';
        post.error = err.message;
        console.error(`[CRON] Errore post ${post.id}:`, err.message);
      }
      changed = true;
    }
  }
  if (changed) savePosts(posts);
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`SocialAI Hub attivo su http://localhost:${PORT}`));
