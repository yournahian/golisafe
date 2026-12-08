import { Router, Request, Response } from 'express';
import { HazardCategory, HazardSeverity } from './hazards';

export interface ClassifyRequest {
  text?: string;
  audioBase64?: string;
  audioMimeType?: string;
  imageBase64?: string;
  currentCategory?: HazardCategory;
}

export interface ClassifyResponse {
  category: HazardCategory;
  severity: HazardSeverity;
  transcript?: string;
  landmark_context?: string;
  waterlogging_depth?: 'Ankle-deep' | 'Knee-deep' | 'Impassable';
  confidence: number;
  fallback: boolean;
  reasoning?: string;
}

const router = Router();

const DHAKA_LANDMARKS = [
  'Dhanmondi',
  'Mirpur',
  'Farmgate',
  'Mohakhali',
  'Badda',
  'Shahbagh',
  'Motijheel',
  'Uttara',
  'Mohammadpur',
  'Banani',
  'Jatrabari',
  'Bijoy Sarani',
  'Gulshan',
  'Khilkhet',
  'Malibagh',
  'Rampura',
  'Moghbazar',
  'Tejgaon',
  'Paltan',
  'Azimpur',
  'Lalbagh',
  'Shyamoli',
  'Kalyanpur',
  'Gabtoli',
  'Bashundhara',
  'Banasree',
  'Elephant Road',
  'New Market',
];

/**
 * Fast Bangla, Banglish, and English rule-based heuristic classifier.
 * Invoked as an immediate offline/timeout fallback.
 */
function heuristicClassify(
  text = '',
  currentCategory?: HazardCategory
): ClassifyResponse {
  const lower = text.toLowerCase();

  let category: HazardCategory = currentCategory || 'pothole_manhole';
  let severity: HazardSeverity = 'Medium';
  let waterlogging_depth: 'Ankle-deep' | 'Knee-deep' | 'Impassable' | undefined;
  let confidence = 0.85;
  let matchedKeyword = false;

  // 1. Waterlogging
  if (
    /pani|water|jola|jal|flood|waterlog|doba|brishti|drain overflow|khal|talap|noyordoma|kadamer|bheshe|waterlogging|পানি|জলাবদ্ধতা|বৃষ্টি/.test(
      lower
    )
  ) {
    category = 'waterlogging';
    confidence = 0.92;
    matchedKeyword = true;

    if (/komor|waist|impassable|thoi thoi|bheshe|boat|duibe|কোমর/.test(lower)) {
      waterlogging_depth = 'Impassable';
      severity = 'Critical';
    } else if (/hathu|knee|dubi|gari|moddho|হাঁটু/.test(lower)) {
      waterlogging_depth = 'Knee-deep';
      severity = 'Critical';
    } else if (/takhnu|ankle|tola|pata|choto|গোড়ালি/.test(lower)) {
      waterlogging_depth = 'Ankle-deep';
      severity = 'Low';
    } else {
      waterlogging_depth = 'Knee-deep';
      severity = 'Medium';
    }
  }
  // 2. Extortion Choke-point
  else if (
    /chanda|extortion|toll|mastaan|threat|danger|chada|chokepoint|hijack|chintai|snatch|gunda|chandabaji|dakat|চাঁদা|মাস্তান|ছিনতাই/.test(
      lower
    )
  ) {
    category = 'extortion_spot';
    severity = 'Critical';
    confidence = 0.9;
    matchedKeyword = true;
  }
  // 3. Unsafe Footbridge
  else if (
    /footbridge|overbridge|bridge|shanko|stairs|railing|railings|step|shiri|pul|ফুটব্রিজ|ওভারব্রিজ|ব্রিজ/.test(
      lower
    )
  ) {
    category = 'unsafe_footbridge';
    confidence = 0.88;
    matchedKeyword = true;
    if (/bhanga|broken|danger|hazard|lored|morichika|slub nai|ভাঙা/.test(lower)) {
      severity = 'Critical';
    } else if (/slippery|pichil|wet|পিচ্ছিল/.test(lower)) {
      severity = 'Low';
    } else {
      severity = 'Medium';
    }
  }
  // 4. Unlit / Dark Alley
  else if (
    /ondhokar|dark|unlit|batti nai|light nai|alley|goli|bati noshto|cherag|street light|andhar|alo nai|অন্ধকার|বাতি|গলি|আলো/.test(
      lower
    )
  ) {
    category = 'unlit_alley';
    confidence = 0.89;
    matchedKeyword = true;
    severity = /chintai|danger|bipod|ekebare|ছিনতাই|বিপদ/.test(lower) ? 'Critical' : 'Medium';
  }
  // 5. Explicit Pothole / Open Manhole keywords
  else if (
    /pothole|manhole|gorto|khana|khanda|dhakna|hole|broken road|গর্ত|ম্যানহোল|ভাঙা রাস্তা/.test(
      lower
    )
  ) {
    category = 'pothole_manhole';
    confidence = 0.86;
    matchedKeyword = true;
    if (
      /open|dhakna nai|bipojjonok|manhole|danger|accident|mora|fatal|খোলা/.test(lower)
    ) {
      severity = 'Critical';
    } else {
      severity = 'Medium';
    }
  } else if (!currentCategory) {
    category = 'pothole_manhole';
    confidence = 0.5;
  }

  // Extract landmark if present
  let landmark_context: string | undefined;
  for (const landmark of DHAKA_LANDMARKS) {
    if (lower.includes(landmark.toLowerCase())) {
      landmark_context = landmark;
      break;
    }
  }

  return {
    category,
    severity,
    transcript: text.trim() || undefined,
    landmark_context,
    waterlogging_depth,
    confidence: matchedKeyword ? confidence : 0.5,
    fallback: true,
    reasoning: matchedKeyword
      ? 'Classified using Bangla/Banglish/English keyword heuristics'
      : 'No Gemini API key configured — preserved selected category',
  };
}

/**
 * POST /api/ai/classify
 * Accepts { text?: string, audioBase64?: string, audioMimeType?: string, imageBase64?: string, currentCategory?: HazardCategory }
 * Calls Gemini 2.5 Flash; falls back to heuristic classifier on error/timeout.
 */
router.post('/classify', async (req: Request, res: Response) => {
  const { text, audioBase64, audioMimeType, imageBase64, currentCategory } =
    req.body as ClassifyRequest;

  const combinedText = (text || '').trim();
  const customApiKey = (
    process.env.AI_API_KEY ||
    process.env.TOKENHARBOR_API_KEY ||
    ''
  )
    .trim()
    .replace(/^["']|["']$/g, '');
  const customBaseUrl = (
    process.env.AI_BASE_URL || 'https://tokenharbor.ai/v1'
  )
    .trim()
    .replace(/\/+$/, '');
  const customModel = (process.env.AI_MODEL || 'deepseek-v4-flash').trim();
  const customVisionModel = (
    process.env.AI_VISION_MODEL || 'deepseek-v4.1-flash'
  ).trim();
  const groqApiKey = (process.env.GROQ_API_KEY || '')
    .trim()
    .replace(/^["']|["']$/g, '');

  const geminiApiKey = (process.env.GEMINI_API_KEY || '')
    .trim()
    .replace(/^["']|["']$/g, '');

  if (!customApiKey && !geminiApiKey) {
    const heuristic = heuristicClassify(combinedText, currentCategory);
    return res.status(200).json(heuristic);
  }

  const hasMedia = Boolean(audioBase64 || imageBase64);
  const timeoutMs = hasMedia ? 20000 : 10000;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const systemPrompt =
      'You are an expert AI civic-safety hazard classifier for GoliSafe in Dhaka, Bangladesh.\n' +
      'You receive citizen voice audio (Bangla, Banglish, or English), a street photo, and/or text.\n\n' +
      'STRICT CLASSIFICATION RULES (choose ONLY one of these 5 categories):\n' +
      '1. "unlit_alley": Dark street, unlit lane/goli, broken or missing streetlights, pitch-black/dim nighttime road.\n' +
      '   - Bangla/Banglish voice cues: অন্ধকার, অন্ধকার গলি, আলো নাই, বাতি নাই, লাইট নষ্ট, স্ট্রিট লাইট নাই, ondhokar, alo nai, batti nai, light noshto, dark alley, unlit.\n' +
      '   - Photo rule: If the photo is dark/nighttime with dim or no street lighting and NO obvious deep standing floodwater, ALWAYS classify as "unlit_alley" (do NOT confuse dark asphalt or night shadows with waterlogging!).\n' +
      '2. "waterlogging": Visible standing floodwater covering the road, submerged feet/wheels, drain overflow.\n' +
      '   - Bangla/Banglish voice cues: পানি জমেছে, জলাবদ্ধতা, হাঁটু পানি, কোমর পানি, রাস্তা ডুবে গেছে, বৃষ্টির পানি, pani, jolaboddhota, hatu pani, komor pani, flood, waterlogging.\n' +
      '   - Photo rule: Only choose "waterlogging" if actual water/puddles/flooding is clearly visible on the street.\n' +
      '3. "pothole_manhole": Open manhole (missing lid), deep pothole, crater, broken/damaged road surface.\n' +
      '   - Bangla/Banglish voice cues: গর্ত, ম্যানহোল, ঢাকনা নাই, খোলা ম্যানহোল, রাস্তা ভাঙা, gorto, manhole, dhakna nai, pothole, broken road.\n' +
      '4. "unsafe_footbridge": Pedestrian footbridge/overbridge hazards — broken stairs/railing, hawkers blocking bridge, snatchers/addicts on footbridge.\n' +
      '   - Bangla/Banglish voice cues: ফুটব্রিজ, ওভারব্রিজ, ব্রিজের সিঁড়ি, হকার, footbridge, overbridge, bridge stairs.\n' +
      '5. "extortion_spot": Illegal toll/chanda collection, mastaan/goons/snatchers threatening drivers or pedestrians.\n' +
      '   - Bangla/Banglish voice cues: চাঁদা, চাঁদাবাজি, মাস্তান, ছিনতাই, গুন্ডা, chanda, chandabaji, extortion, mastaan, snatcher, hijack.\n\n' +
      'INSTRUCTIONS:\n' +
      '- If audio is provided: FIRST listen carefully and transcribe the exact spoken Bangla/Banglish/English words into "transcript". Then classify strictly based on what the speaker actually said.\n' +
      '- If an image is provided: First describe what you literally see (lighting level, road surface, water, bridge, etc.) in "reasoning", then pick the most accurate category.\n' +
      '- Severity: "Critical" for immediate life/safety danger (open manhole, knee/waist-deep flood, extortion, pitch-black crime-prone alley, broken bridge), "Medium" for moderate hazard, "Low" for minor hazard.\n' +
      '- If category is "waterlogging", set "waterlogging_depth" to "Ankle-deep", "Knee-deep", or "Impassable". Otherwise omit it.\n' +
      '- Extract "landmark_context" only if a Dhaka area/road is clearly mentioned.\n' +
      '- Return ONLY a valid JSON object with keys: transcript, reasoning, category, severity, landmark_context, waterlogging_depth, confidence.';

    const userPromptText = combinedText
      ? `Additional user note: "${combinedText}". Analyze the attached audio/image/note carefully and return ONLY a JSON object.`
      : 'Analyze the attached audio and/or image carefully following the system rules and return ONLY a JSON object.';

    let rawText = '{}';
    let usedModel = customApiKey ? customModel : 'gemini-3.5-flash-lite';
    let transcribedVoice = '';

    // If audio is attached and GROQ_API_KEY is configured, transcribe Bangla/Banglish/English audio first (~0.4s)
    if (audioBase64 && groqApiKey) {
      const cleanAudio = audioBase64.replace(/^data:audio\/[^;]+;base64,/, '');
      const audioBuf = Buffer.from(cleanAudio, 'base64');
      const ext =
        audioMimeType && audioMimeType.includes('wav')
          ? 'wav'
          : audioMimeType && audioMimeType.includes('mp3')
            ? 'mp3'
            : 'm4a';
      const mime =
        audioMimeType && audioMimeType.startsWith('audio/')
          ? audioMimeType
          : 'audio/mp4';

      const form = new FormData();
      form.append('file', new Blob([audioBuf], { type: mime }), `voice.${ext}`);
      form.append('model', 'whisper-large-v3-turbo');
      form.append(
        'prompt',
        'Dhaka Bangladesh street safety hazard report in Bangla, Banglish, or English: পানি, জলাবদ্ধতা, গর্ত, ম্যানহোল, অন্ধকার গলি, চাঁদা, ফুটব্রিজ, waterlogging, pothole, manhole, dark alley, chanda, footbridge.',
      );

      const whisperRes = await fetch(
        'https://api.groq.com/openai/v1/audio/transcriptions',
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${groqApiKey}` },
          body: form,
          signal: controller.signal,
        },
      );
      if (whisperRes.ok) {
        const wJson: any = await whisperRes.json();
        transcribedVoice = (wJson?.text || '').trim();
      }
    }

    const effectiveText = [transcribedVoice, combinedText]
      .filter(Boolean)
      .join(' ')
      .trim();
    const effectiveUserPrompt = effectiveText
      ? `Citizen report text/transcript: "${effectiveText}". Analyze carefully and return ONLY a JSON object.`
      : userPromptText;

    if (customApiKey && (!audioBase64 || transcribedVoice || imageBase64 || combinedText)) {
      const targetModel = imageBase64 ? customVisionModel : customModel;
      usedModel = targetModel;

      const contentParts: any[] = [];
      if (imageBase64) {
        const cleanImg = imageBase64.replace(/^data:image\/[^;]+;base64,/, '');
        contentParts.push({
          type: 'image_url',
          image_url: { url: `data:image/jpeg;base64,${cleanImg}` },
        });
      }
      contentParts.push({ type: 'text', text: effectiveUserPrompt });

      const oaiRes = await fetch(`${customBaseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${customApiKey}`,
        },
        body: JSON.stringify({
          model: targetModel,
          temperature: 0.0,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: systemPrompt },
            {
              role: 'user',
              content:
                contentParts.length === 1 ? effectiveUserPrompt : contentParts,
            },
          ],
        }),
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (!oaiRes.ok) {
        let errSnippet = '';
        try {
          const errJson: any = await oaiRes.json();
          errSnippet = errJson?.error?.message?.slice(0, 80) || errJson?.error?.code || '';
        } catch {
          // ignore
        }
        throw new Error(
          `AI provider failed [${targetModel}:${oaiRes.status}${errSnippet ? `(${errSnippet})` : ''}]`,
        );
      }

      const oaiJson: any = await oaiRes.json();
      rawText = oaiJson?.choices?.[0]?.message?.content || '{}';
    } else if (geminiApiKey) {
      const candidateModels = process.env.GEMINI_MODEL
        ? [process.env.GEMINI_MODEL.trim()]
        : ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-flash-lite-latest', 'gemini-flash-latest'];

      const parts: any[] = [];

      if (imageBase64) {
        parts.push({
          inline_data: {
            mime_type: 'image/jpeg',
            data: imageBase64.replace(/^data:image\/[^;]+;base64,/, ''),
          },
        });
      }

      if (audioBase64) {
        const resolvedMime =
          audioMimeType && audioMimeType.startsWith('audio/')
            ? audioMimeType
            : 'audio/mp4';
        parts.push({
          inline_data: {
            mime_type: resolvedMime,
            data: audioBase64.replace(/^data:audio\/[^;]+;base64,/, ''),
          },
        });
      }

      parts.push({ text: userPromptText });

      let response: any = null;
      const failureDetails: string[] = [];

      for (const model of candidateModels) {
        usedModel = model;
        const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${geminiApiKey}`;
        const attempt = await fetch(geminiUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            system_instruction: {
              parts: [{ text: systemPrompt }],
            },
            contents: [{ role: 'user', parts }],
            generationConfig: {
              response_mime_type: 'application/json',
              temperature: 0.0,
            },
          }),
          signal: controller.signal,
        });
        if (attempt.ok) {
          response = attempt;
          break;
        }
        let errSnippet = '';
        try {
          const errJson: any = await attempt.json();
          errSnippet = errJson?.error?.status || errJson?.error?.message?.slice(0, 60) || '';
        } catch {
          // ignore
        }
        failureDetails.push(`${model}:${attempt.status}${errSnippet ? `(${errSnippet})` : ''}`);
      }

      clearTimeout(timeoutId);

      if (!response || !response.ok) {
        throw new Error(`Gemini API failed [${failureDetails.join(', ')}]`);
      }

      const jsonResult: any = await response.json();
      rawText = jsonResult?.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
    } else {
      throw new Error(
        'Voice transcription requires GROQ_API_KEY (TokenHarbor Agent Pass models do not accept raw audio)',
      );
    }

    // Parse extracted JSON
    let parsed: any = {};
    try {
      parsed = JSON.parse(rawText.replace(/```json/g, '').replace(/```/g, '').trim());
    } catch {
      parsed = {};
    }

    const VALID_CATEGORIES: HazardCategory[] = [
      'pothole_manhole',
      'waterlogging',
      'unlit_alley',
      'unsafe_footbridge',
      'extortion_spot',
    ];

    const VALID_SEVERITIES: HazardSeverity[] = ['Low', 'Medium', 'Critical'];

    const category: HazardCategory = VALID_CATEGORIES.includes(parsed.category)
      ? parsed.category
      : heuristicClassify(effectiveText || combinedText, currentCategory).category;

    const severity: HazardSeverity = VALID_SEVERITIES.includes(parsed.severity)
      ? parsed.severity
      : 'Medium';

    const confidence =
      typeof parsed.confidence === 'number' && parsed.confidence >= 0 && parsed.confidence <= 1
        ? Number(parsed.confidence.toFixed(2))
        : 0.95;

    const result: ClassifyResponse = {
      category,
      severity,
      transcript:
        typeof parsed.transcript === 'string' && parsed.transcript.trim()
          ? parsed.transcript.trim()
          : transcribedVoice || combinedText || undefined,
      landmark_context: parsed.landmark_context || undefined,
      waterlogging_depth:
        category === 'waterlogging' &&
        ['Ankle-deep', 'Knee-deep', 'Impassable'].includes(parsed.waterlogging_depth)
          ? parsed.waterlogging_depth
          : undefined,
      confidence,
      fallback: false,
      reasoning: parsed.reasoning || `Classified by ${usedModel}`,
    };

    return res.status(200).json(result);
  } catch (error: any) {
    clearTimeout(timeoutId);
    // Graceful fallback on timeout or API error
    const fallbackResult = heuristicClassify(combinedText, currentCategory);
    if (!combinedText) {
      fallbackResult.reasoning = `Gemini request failed (${error?.name === 'AbortError' ? 'timeout' : error?.message || 'error'}) — preserved selected category`;
    }
    return res.status(200).json(fallbackResult);
  }
});

export default router;
