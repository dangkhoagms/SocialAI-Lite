# MCP server của SocialAI Lite (98 tool: Zalo, Facebook, săn khách, workflow) qua stdio.
# Chỉ cần thư mục mcp/: các server dùng module có sẵn của Node, không cần npm install.
# Liệt kê tool chạy được ngay; gọi tool thì app SocialAI phải đang chạy trên máy người dùng:
#   docker run -i --rm -e SOCIALAI_URL=http://host.docker.internal:8789 \
#     -v /duong-dan/SocialAI-Lite/data/claude-api.json:/key.json:ro -e SOCIALAI_KEY_FILE=/key.json socialai-mcp
FROM node:22-alpine

WORKDIR /app
COPY package.json glama.json LICENSE ./
COPY mcp/ ./mcp/

USER node
ENTRYPOINT ["node", "mcp/all-mcp.mjs"]
