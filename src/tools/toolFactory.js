/**
 * Fábrica ligera de herramientas compatible con el adaptador de Mastra,
 * sin dependencias de @langchain/core.
 */
export function defineTool(fn, { name, description, schema }) {
    return {
        name,
        description,
        schema,
        invoke: (inputData, config = {}) => fn(inputData, config),
    };
}
