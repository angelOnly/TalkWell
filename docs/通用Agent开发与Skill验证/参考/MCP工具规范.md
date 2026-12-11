# MCP 工具规范

模型上下文协议（MCP）允许服务端公开供语言模型调用的工具。模型可以通过工具查询数据库、调用 API、执行计算等，与外部系统交互。每个工具由唯一名称标识，并带有描述其结构约定的元数据。

## 用户交互方式

MCP 工具由模型控制。语言模型可以根据上下文理解和用户的提示词，自动发现并调用工具。

实现方可以选择符合自身需求的界面来公开工具。协议允许不同的用户交互方式。

> 为保障信任和安全，应始终有人参与，并能拒绝工具调用。

应用应做到以下几点。

- 在界面上明确展示哪些工具已提供给模型。
- 调用工具时给出醒目的界面提示。
- 为操作提供确认提示，让用户能够参与决定。

## 能力声明

支持工具的服务端必须声明 `tools` 能力。

```json
{
  "capabilities": {
    "tools": {
      "listChanged": true
    }
  }
}
```

`listChanged` 表示可用工具列表变化时，服务端是否发送通知。

## 协议消息

### 列出工具

客户端发送 `tools/list` 请求来发现可用工具。该请求支持服务端分页。

**请求**

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/list",
  "params": {
    "cursor": "optional-cursor-value"
  }
}
```

**响应**

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "result": {
    "tools": [
      {
        "name": "get_weather",
        "title": "天气信息服务",
        "description": "查询指定地点的当前天气信息",
        "inputSchema": {
          "type": "object",
          "properties": {
            "location": {
              "type": "string",
              "description": "城市名称或邮政编码"
            }
          },
          "required": [
            "location"
          ]
        }
      }
    ],
    "nextCursor": "next-page-cursor"
  }
}
```

### 调用工具

客户端发送 `tools/call` 请求来调用工具。

**请求**

```json
{
  "jsonrpc": "2.0",
  "id": 2,
  "method": "tools/call",
  "params": {
    "name": "get_weather",
    "arguments": {
      "location": "纽约"
    }
  }
}
```

**响应**

```json
{
  "jsonrpc": "2.0",
  "id": 2,
  "result": {
    "content": [
      {
        "type": "text",
        "text": "纽约当前天气\n气温 72°F\n天气状况 局部多云"
      }
    ],
    "isError": false
  }
}
```

### 工具列表变更通知

可用工具列表变化时，声明了 `listChanged` 的服务端应发送通知。

```json
{
  "jsonrpc": "2.0",
  "method": "notifications/tools/list_changed"
}
```

## 消息流程

```mermaid
sequenceDiagram
    participant LLM as 大语言模型
    participant Client as 客户端
    participant Server as 服务端

    Note over Client,Server: 发现工具
    Client->>Server: tools/list
    Server-->>Client: 工具列表

    Note over Client,LLM: 选择工具
    LLM->>Client: 选择要使用的工具

    Note over Client,Server: 调用工具
    Client->>Server: tools/call
    Server-->>Client: 工具结果
    Client->>LLM: 处理结果

    Note over Client,Server: 工具更新
    Server--)Client: tools/list_changed
    Client->>Server: tools/list
    Server-->>Client: 更新后的工具列表
```

## 数据类型

### 工具

工具定义包含以下字段。

- `name` 是工具的唯一标识。
- `title` 是供人阅读和在界面显示的可选名称。
- `description` 用人能读懂的文字描述功能。
- `inputSchema` 是定义预期入参的 JSON Schema。
- `outputSchema` 是定义预期输出结构的可选 JSON Schema。
- `annotations` 是描述工具行为的可选属性。

> 出于信任和安全考虑，客户端必须将来源未经信任的工具注解视为不可信。信任限于可信服务端提供的注解。

### 工具结果

工具结果可以包含结构化内容或非结构化内容。

非结构化内容放在结果的 `content` 字段里，其中可以包含多个不同类型的内容项。

> 文本、图像、音频、资源链接和嵌入资源都支持可选的注解，可描述受众、优先级和修改时间。注解的格式与资源及提示词所用的格式相同。

#### 文本内容

```json
{
  "type": "text",
  "text": "工具结果文本"
}
```

#### 图像内容

```json
{
  "type": "image",
  "data": "base64-encoded-data",
  "mimeType": "image/png",
  "annotations": {
    "audience": [
      "user"
    ],
    "priority": 0.9
  }
}
```

此示例展示了可选的注解。

#### 音频内容

```json
{
  "type": "audio",
  "data": "base64-encoded-audio-data",
  "mimeType": "audio/wav"
}
```

#### 资源链接

工具可以返回资源链接来补充上下文或数据。此时工具返回一个 URI，供客户端订阅或获取资源。

```json
{
  "type": "resource_link",
  "uri": "file:///project/src/main.rs",
  "name": "main.rs",
  "description": "应用主入口",
  "mimeType": "text/x-rust",
  "annotations": {
    "audience": [
      "assistant"
    ],
    "priority": 0.9
  }
}
```

资源链接支持与普通资源相同格式的注解，可帮助客户端决定怎么使用资源。

> 工具回包里的资源链接可以直接使用。它们与 `resources/list` 列出的资源范围可能不同。

#### 嵌入资源

工具可以使用合适的 URI 方案嵌入资源，补充上下文或数据。使用嵌入资源的服务端应实现 `resources` 能力。

```json
{
  "type": "resource",
  "resource": {
    "uri": "file:///project/src/main.rs",
    "mimeType": "text/x-rust",
    "text": "fn main() {\n    println!(\"Hello world!\");\n}"
  },
  "annotations": {
    "audience": [
      "user",
      "assistant"
    ],
    "priority": 0.7,
    "lastModified": "2025-05-03T14:30:00Z"
  }
}
```

嵌入资源支持与普通资源相同格式的注解，可帮助客户端决定怎么使用资源。

#### 结构化内容

结构化内容以 JSON 对象形式放在结果的 `structuredContent` 字段中。

为兼容已有客户端，返回结构化内容的工具也应在 `TextContent` 块中返回序列化后的 JSON。

> `structuredContent` 是服务端产生的工具结果数据。大语言模型的“结构化输出”则是按 Schema 约束模型生成内容的另一项能力。

#### 输出 Schema

工具可以提供输出 Schema 来校验结构化结果。提供时适用以下要求。

- 服务端必须返回符合该 Schema 的结构化结果。
- 客户端应按该 Schema 校验结构化结果。

**带输出 Schema 的工具定义**

```json
{
  "name": "get_weather_data",
  "title": "天气数据查询",
  "description": "获取指定地点的当前天气数据",
  "inputSchema": {
    "type": "object",
    "properties": {
      "location": {
        "type": "string",
        "description": "城市名称或邮政编码"
      }
    },
    "required": [
      "location"
    ]
  },
  "outputSchema": {
    "type": "object",
    "properties": {
      "temperature": {
        "type": "number",
        "description": "摄氏温度"
      },
      "conditions": {
        "type": "string",
        "description": "天气状况说明"
      },
      "humidity": {
        "type": "number",
        "description": "湿度百分比"
      }
    },
    "required": [
      "temperature",
      "conditions",
      "humidity"
    ]
  }
}
```

**该工具的一份有效响应**

```json
{
  "jsonrpc": "2.0",
  "id": 5,
  "result": {
    "content": [
      {
        "type": "text",
        "text": "{\"temperature\": 22.5, \"conditions\": \"局部多云\", \"humidity\": 65}"
      }
    ],
    "structuredContent": {
      "temperature": 22.5,
      "conditions": "局部多云",
      "humidity": 65
    }
  }
}
```

输出 Schema 能帮助客户端和大语言模型正确处理结构化输出。

- 可以严格校验响应是否符合 Schema。
- 可以提供类型信息，方便和编程语言集成。
- 可以指导客户端和大语言模型正确解析、使用返回数据。
- 有助于形成更明确的文档，改善开发体验。

## 错误处理

工具使用两种机制报告错误。

1. **协议错误。** 通过标准 JSON-RPC 错误报告，例如工具不存在、参数不合法或服务端错误。
2. **工具执行错误。** 通过工具结果的 `isError: true` 报告，例如 API 调用失败、输入数据无效或业务逻辑错误。

**协议错误示例**

```json
{
  "jsonrpc": "2.0",
  "id": 3,
  "error": {
    "code": -32602,
    "message": "工具名无效，未找到 invalid_tool_name"
  }
}
```

**工具执行错误示例**

```json
{
  "jsonrpc": "2.0",
  "id": 4,
  "result": {
    "content": [
      {
        "type": "text",
        "text": "获取天气数据失败，超过 API 调用频率限制"
      }
    ],
    "isError": true
  }
}
```

## 安全要求

1. 服务端必须做到以下几点。
   - 校验所有工具输入。
   - 提供适当的访问控制。
   - 限制工具调用频率。
   - 清理工具输出。
2. 客户端应做到以下几点。
   - 敏感操作要求用户确认。
   - 调用服务端前向用户展示工具入参，防止恶意或意外的数据外传。
   - 将工具结果交给大语言模型前先校验。
   - 为工具调用设置超时。
   - 记录工具使用情况，供审计。
