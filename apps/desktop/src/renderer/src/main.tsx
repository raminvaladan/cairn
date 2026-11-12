import "./boot";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Frame } from "./frame/Frame";
import { ToastProvider } from "./ui/dialog";

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <StrictMode>
      <ToastProvider>
        <Frame />
      </ToastProvider>
    </StrictMode>,
  );
