# Chat Backend

A RESTful chat backend built with Node.js, TypeScript, Express, PostgreSQL, Prisma, and Firebase Admin SDK.

PostgreSQL stores users, chats, and chat membership. Firebase Firestore stores messages, read receipts, last-seen data, and message edit timestamps.

## Features

- Create users
- Create or retrieve one-to-one chats
- Create group chats
- Add or remove group participants
- Send messages
- Retrieve ordered and paginated messages
- Mark individual messages as read
- Update a participant's last-seen message
- Edit a message owned by the requester
- Delete a message owned by the requester
- List a user's chats with participants and latest activity

## Tech Stack

- Node.js
- TypeScript
- Express 5
- PostgreSQL
- Prisma 7
- Firebase Admin SDK / Firestore
- Zod request validation
- Docker Compose

## Project Structure

```text
src/
├── controllers/
│   ├── chat.controller.ts
│   └── user.controller.ts
├── routes/
│   ├── chat.routes.ts
│   └── user.routes.ts
├── lib/
│   ├── firebase.ts
│   └── prisma.ts
├── generated/prisma/
├── app.ts
└── server.ts
```

- **Routes** map HTTP methods and paths to controller functions.
- **Controllers** validate input and coordinate Prisma and Firestore operations.
- **`lib/prisma.ts`** creates the PostgreSQL Prisma client.
- **`lib/firebase.ts`** initializes Firebase Admin and exports Firestore.

## Prerequisites

Install the following tools:

- Node.js 20 or newer
- npm
- Docker and Docker Compose
- A Firebase project with Firestore enabled
- A Firebase service-account JSON file

## Installation

1. Clone the repository and enter the project directory:

```bash
git clone <repository-url>
cd chat_backend
```

2. Install dependencies:

```bash
npm install
```

3. Start PostgreSQL:

```bash
docker compose up -d
```

The default database is available at:

```text
Host: localhost
Port: 5432
Database: chatdb
User: chatuser
Password: chatpassword
```

4. Create the local environment file:

```bash
cp .env.example .env
```

`.env` should contain:

```env
PORT=5000
DATABASE_URL="postgresql://chatuser:chatpassword@localhost:5432/chatdb"
GOOGLE_APPLICATION_CREDENTIALS="/absolute/path/to/serviceAccountKey.json"
```

Do not commit the Firebase credential file or real `.env` values.

5. Initialize Firebase credentials.

You can either set `GOOGLE_APPLICATION_CREDENTIALS` to an absolute path or export it in your terminal:

```bash
export GOOGLE_APPLICATION_CREDENTIALS="/absolute/path/to/serviceAccountKey.json"
```

The credential must belong to a Firebase project with Firestore enabled.

6. Generate the Prisma client and apply migrations:

```bash
npx prisma generate
npx prisma migrate dev --name init
```

If the database schema is already migrated, generate the client and start the server directly:

```bash
npm run dev
```

The server runs at `http://localhost:5000` by default.

## Available Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Start the server with file watching |
| `npm start` | Start the server once |
| `npm run typecheck` | Check all TypeScript files |
| `npm run test-db` | Run the database test script |
| `npx prisma studio` | Open Prisma Studio |
| `npx prisma migrate dev --name <name>` | Create and apply a database migration |

## Database Model

The Prisma schema contains:

- `User` - name, email, and chat memberships
- `Chat` - one-to-one or group chat metadata
- `ChatParticipant` - relation between users and chats

`Chat.isGroup` identifies group chats. Membership is stored in `ChatParticipant`, and PostgreSQL cascade deletion removes memberships when a user or chat is deleted.

## API Routes

Both `/chat` and `/chats` prefixes are currently accepted. Both `/user` and `/users` prefixes are accepted.

### Health check

```http
GET /health
```

Response:

```json
{
  "success": true,
  "message": "Chat backend is running"
}
```

### Create a user

```http
POST /users
Content-Type: application/json
```

```json
{
  "name": "Arvind",
  "email": "arvind@example.com"
}
```

### Create or retrieve a one-to-one chat

```http
POST /chat/create
Content-Type: application/json
```

```json
{
  "userAId": "user-a-uuid",
  "userBId": "user-b-uuid"
}
```

The controller prevents users from creating a chat with themselves and returns an existing chat instead of creating a duplicate.

### Create a group chat

```http
POST /chat/group/create
Content-Type: application/json
```

```json
{
  "creatorId": "creator-uuid",
  "participantIds": [
    "participant-one-uuid",
    "participant-two-uuid"
  ]
}
```

The group must contain at least three unique users.

### Add group participants

```http
POST /chat/:chatId/participants
Content-Type: application/json
```

```json
{
  "requesterId": "requester-uuid",
  "participantIds": [
    "new-participant-uuid"
  ]
}
```

Duplicate memberships are ignored by the Prisma insert operation.

### Remove a group participant

```http
DELETE /chat/:chatId/participants/:participantId
Content-Type: application/json
```

```json
{
  "requesterId": "requester-uuid"
}
```

The requester must be an existing member of the group.

### Send a message

```http
POST /chat/:chatId/message/send
Content-Type: application/json
```

```json
{
  "senderId": "sender-uuid",
  "text": "Hello!"
}
```

The message is stored in Firestore, while its chat's `lastMessageAt` value is updated in PostgreSQL.

### Get messages

```http
GET /chat/:chatId/messages?userId=sender-uuid&limit=50&cursor=optional-message-id
```

Parameters:

| Parameter | Required | Description |
| --- | --- | --- |
| `userId` | Yes | UUID of the requester |
| `limit` | No | Page size from 1 to 100; defaults to 50 |
| `cursor` | No | Message document ID used for the next page |

Messages are returned in ascending timestamp order.

### Mark a message as read

```http
POST /chat/:chatId/message/:messageId/read
Content-Type: application/json
```

```json
{
  "userId": "reader-uuid"
}
```

The sender cannot mark their own message as read.

### Update last seen

```http
POST /chat/:chatId/lastseen
Content-Type: application/json
```

```json
{
  "userId": "reader-uuid",
  "messageId": "last-read-message-id"
}
```

### Edit a message

```http
PATCH /chat/:chatId/message/:messageId
Content-Type: application/json
```

```json
{
  "senderId": "sender-uuid",
  "text": "Updated message"
}
```

Only the original sender can edit a message. Firestore stores an `editedAt` server timestamp.

### Delete a message

```http
DELETE /chat/:chatId/message/:messageId
Content-Type: application/json
```

```json
{
  "senderId": "sender-uuid"
}
```

Only the original sender can delete a message.

### List a user's chats

```http
GET /user/:userId/chats
```

This endpoint combines PostgreSQL chat/member data with:

- The latest Firestore message
- The user's last-seen record
- Latest-chat ordering

## Firestore Structure

```text
chats/{chatId}/
├── messages/{messageId}
│   └── readReceipts/{userId}
└── lastSeen/{userId}
```

Example message document:

```json
{
  "senderId": "sender-uuid",
  "text": "Hello!",
  "createdAt": "Firestore Timestamp",
  "editedAt": "Firestore Timestamp"
}
```

The `editedAt` field is added only after a message is edited.

## Standard Error Responses

Most errors use this shape:

```json
{
  "success": false,
  "message": "Description of the error"
}
```

Common status codes:

| Status | Meaning |
| --- | --- |
| `400` | Invalid or missing input |
| `403` | Requester is not authorized for the operation |
| `404` | User, chat, or message was not found |
| `409` | A duplicate resource already exists |
| `500` | Unexpected server or database error |

## Security and Next Steps

The current requester identity is supplied in request bodies or query parameters. This implementation does not yet authenticate JWT or session tokens.

Before deploying to production:

- Add authentication middleware
- Derive requester IDs from verified tokens
- Add authorization roles for group management
- Configure CORS
- Add rate limiting
- Configure Firestore security rules
- Configure HTTPS
- Use secret management instead of committing service-account credentials
- Add automated tests

## Development Verification

Run:

```bash
npm run typecheck
```
