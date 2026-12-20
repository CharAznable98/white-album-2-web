import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { Controls } from "./ui/Controls";
import { installBrowserBack } from "./ui/browserBack";
import "./styles.css";
import "./ui/system.css";

installBrowserBack();
createRoot(document.getElementById("root")!).render(<Controls><App /></Controls>);
