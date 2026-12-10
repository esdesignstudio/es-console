// 組出一個 MCP server：工具、伺服器說明、prompts。每個請求建一個（無狀態）。
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import type { McpContext } from './context'
import { SERVER_INSTRUCTIONS, SPLIT_PROMPT, UPLOAD_PROMPT } from './instructions'
import { registerMediaTools } from './tools/media'
import { registerReadTools } from './tools/read'
import { registerSchemaTools } from './tools/schema'
import { registerWriteTools } from './tools/write'

const userText = (text: string) => ({ messages: [{ role: 'user' as const, content: { type: 'text' as const, text } }] })

export function buildMcpServer(ctx: McpContext): McpServer {
  const server = new McpServer({ name: 'es-console-dcsn', version: '1.0.0' }, { instructions: SERVER_INSTRUCTIONS })
  registerReadTools(server, ctx)
  registerWriteTools(server, ctx)
  registerMediaTools(server, ctx)
  registerSchemaTools(server, ctx)

  server.registerPrompt('upload-content', {
    title: '上稿',
    description: '把一份內容上稿到臘腸狗後台的某個頁面：先確認站台與語系、讀 schema 與現有內容、跟 PM 確認區塊對照後存草稿。',
    argsSchema: {
      site: z.string().describe('站台代號（key）'),
      page: z.string().describe('目標頁面的內容類型 id'),
      source_description: z.string().describe('內容來源的說明（檔案、設計稿連結或貼上的文字）'),
    },
  }, a => userText(UPLOAD_PROMPT(a)))

  server.registerPrompt('split-long-document', {
    title: '長文件拆成多筆',
    description: '把一份長文件（年報、永續報告書等）依章節拆成集合裡的多筆內容：先整份規劃給 PM 確認，再一筆一筆寫入並逐筆比對原文。',
    argsSchema: {
      site: z.string().describe('站台代號（key）'),
      collection: z.string().describe('要寫入的集合 id'),
      source_description: z.string().describe('來源文件的說明（檔案路徑或名稱）'),
    },
  }, a => userText(SPLIT_PROMPT(a)))

  return server
}
