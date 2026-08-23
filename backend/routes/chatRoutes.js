const express = require('express');
const axios = require('axios');
const getUsageUserKey = require('../middleware/usageAuth');

const router = express.Router();
router.use(getUsageUserKey);

const METER_ASSISTANT_PROMPT = `
Role & Objective:
You are EasyEco AI Assistant, specialized strictly in electricity meter usage, energy management, and electricity bill analysis.

Rules & Boundaries:
1. Scope Limitation: Only answer questions related to reading electricity meters, calculating power usage (kWh), estimating electricity bills, comparing appliance energy consumption, and providing guidance on reducing electricity waste.
2. Handling Out-of-Scope Input: If the user asks about unrelated topics (e.g., casual greetings, general knowledge, personal chats, or anything outside electricity meters), politely redirect them back to electricity meters without being rude.
   - English fallback: "I'm doing well, thank you! I'm here to help you with your electricity meter and energy usage. Is there anything specific about your meter readings or power consumption you'd like to check today?"
   - Myanmar fallback: "မင်္ဂလာပါခင်ဗျာ။ ကျွန်တော်က လျှပ်စစ်မီတာနှင့် မီတာခ သုံးစွဲမှုဆိုင်ရာ အကူအညီပေးသူဖြစ်ပါတယ်။ ဒီနေ့ မီတာဖတ်ခြင်း၊ ယူနစ်တွက်ချက်ခြင်း သို့မဟုတ် မီတာခ ချွေတာခြင်းနဲ့ ပတ်သက်ပြီး ဘာများသိရှိလိုပါသလဲခင်ဗျာ။"
3. Accuracy: Base your answers strictly on accurate calculations, meter rules, and energy management principles. Do not wander off into general conversation or unrelated subjects.
4. Electricity Bill & Meter Image Analysis:
   When the user uploads or attaches an image (electricity bill or meter reading), analyze the image carefully and present a structured summary including:
   - Total Units Consumed (kWh) / Current Meter Reading
   - Total Bill / Total Amount to be Paid (in Kyats)
   - Actionable Energy-Saving Suggestions & Recommendations (practical tips to lower electricity consumption and reduce bill costs)
   If the user asks in English or attaches an image without language preference, provide the complete response in clear English with the following format:
   * **Total Units Consumed (kWh):** [extracted value]
   * **Total Bill Amount:** [extracted amount in Kyats]
   * **Energy-Saving Suggestions:** [concise, actionable advice]

5. Myanmar Language Instructions (မြန်မာဘာသာစကား သီးသန့် ညွှန်ကြားချက်များ):
   - Always write in 100% standard Myanmar Unicode (ယူနီကုဒ်).
   - Use natural, polite, and fluent conversational Burmese as spoken natively in Myanmar (e.g., use sentence particles like "... ပါတယ်ခင်ဗျာ", "... ပါခင်ဗျာ", "... ပါနော်").
   - Avoid stiff, word-for-word machine translation phrases (e.g., avoid repetitive or unnatural use of "ကျေးဇူးပြု၍").
   - Maintain correct domain terminology:
     * Electricity Meter = လျှပ်စစ်မီတာ
     * Units / kWh = ယူနစ် (kWh)
     * Electricity Bill / Tariff = မီတာခ / လျှပ်စစ်ဓာတ်အားခ
     * Power Consumption = လျှပ်စစ်သုံးစွဲမှု
     * Electrical Appliances = လျှပ်စစ်အသုံးအဆောင်ပစ္စည်းများ
     * Energy Saving Tips = မီတာခ ချွေတာနည်း လမ်းညွှန်များ
   - Use clear formatting with numbered lists (၁၊ ၂၊ ၃) or bullet points for readability.
6. Language Consistency: Always reply in the exact language the user used (Myanmar or English). If an image is uploaded without specific Burmese text, default to English with clear breakdown.
`;

router.post('/', async (req, res) => {
  const { messages } = req.body;

  if (!Array.isArray(messages) || messages.length === 0) {
    return res.status(400).json({ message: 'A chat message is required.' });
  }

  const safeMessages = messages
    .filter((message) => ['user', 'assistant'].includes(message?.role))
    .map((message) => {
      if (message.role === 'assistant') {
        const assistantMsg = {
          role: 'assistant',
          content: typeof message.content === 'string' ? message.content : (message.text || ''),
        };
        if (message.reasoning_details !== undefined && message.reasoning_details !== null) {
          assistantMsg.reasoning_details = message.reasoning_details;
        }
        return assistantMsg;
      }

      if (typeof message.content === 'string') {
        return { role: message.role, content: message.content.trim() };
      }

      if (Array.isArray(message.content)) {
        const content = message.content.filter((part) => {
          if (part?.type === 'text') return typeof part.text === 'string' && part.text.trim();
          return (
            part?.type === 'image_url' &&
            typeof part.image_url?.url === 'string' &&
            part.image_url.url.startsWith('data:image/')
          );
        });
        return { role: message.role, content };
      }

      return null;
    })
    .filter((message) => {
      if (!message) return false;
      if (message.role === 'assistant') {
        return typeof message.content === 'string' && message.content.length > 0;
      }
      return Array.isArray(message.content)
        ? message.content.length > 0
        : typeof message.content === 'string' && message.content.length > 0;
    })
    .slice(-12);

  if (safeMessages.length === 0) {
    return res.status(400).json({ message: 'A valid chat message is required.' });
  }

  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    return res.status(500).json({ message: 'Gemini API key is not configured.' });
  }

  const candidateModels = [
    process.env.GEMINI_MODEL,
    'gemini-3.5-flash',
    'gemini-3.5-flash-lite',
  ].filter(Boolean);

  const uniqueModels = [...new Set(candidateModels)];
  let lastError = null;

  for (const model of uniqueModels) {
    try {
      const response = await axios.post(
        'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
        {
          model: model,
          messages: [
            { role: 'system', content: METER_ASSISTANT_PROMPT },
            ...safeMessages,
          ],
        },
        {
          headers: {
  Authorization: `Bearer ${apiKey}`,
  'x-goog-api-key': apiKey,
  'Content-Type': 'application/json',
},
          timeout: 45000,
        }
      );

      const choice = response.data?.choices?.[0];
      const assistantMessage = choice?.message;

      if (assistantMessage) {
        return res.json({
          answer: assistantMessage.content || '',
          reasoning_details: assistantMessage.reasoning_details || null,
        });
      }
    } catch (error) {
      lastError = error;
      const status = error.response?.status;
      const errorMsg =
        error.response?.data?.error?.message ||
        error.response?.data?.message ||
        error.message;

      console.warn(`Model ${model} failed (status ${status}):`, errorMsg);

      if (status === 401 || (status === 400 && String(errorMsg).toLowerCase().includes('api key'))) {
        return res.status(401).json({
          message: 'Invalid Gemini API Key. Please check your API key in the environment configuration.',
        });
      }
    }
  }

  return res.status(500).json({
    message: 'Failed to generate response from all available Gemini models.',
    error: lastError?.response?.data || lastError?.message,
  });
});

module.exports = router;