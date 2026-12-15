
import express from "express";
import userRoutes from "./routes/user.routes";
import chatRoutes from "./routes/chat.routes";

const app = express();

// Parse JSON request bodies
app.use(express.json());

// Register routes
app.use("/users", userRoutes);
app.use("/chats", chatRoutes);

// Health check
app.get("/health", (_req, res) => {
  res.json({
    success: true,
    message: "Chat backend is running",
  });
});

export default app;
