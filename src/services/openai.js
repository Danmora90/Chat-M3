import { ChatOpenAI } from "@langchain/openai";

/**
 * Crea y configura el modelo de OpenAI
 * @returns {ChatOpenAI} Modelo configurado
 */
export function createOpenAIModel() {
    const parsedTemp = Number.parseFloat(process.env.OPENAI_TEMPERATURE ?? '0.2');
    const temperature = Number.isFinite(parsedTemp) ? parsedTemp : 0.2;

    return new ChatOpenAI({
        modelName: process.env.OPENAI_MODEL || 'gpt-4.1-mini',
        temperature,
        openAIApiKey: process.env.OPENAI_API_KEY,
    });
}
