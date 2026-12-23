import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, RouterProvider } from "react-router";
import { Layout } from "./components/Layout";
import "./index.css";
import { Download } from "./pages/Download";
import { FeatureAreaPage, FeaturesOverview } from "./pages/Features";
import { Guide } from "./pages/Guide";
import { Home } from "./pages/Home";
import { NotFound } from "./pages/NotFound";

const router = createBrowserRouter([
  {
    element: <Layout />,
    children: [
      { index: true, element: <Home /> },
      { path: "features", element: <FeaturesOverview /> },
      { path: "features/:slug", element: <FeatureAreaPage /> },
      { path: "download", element: <Download /> },
      { path: "guide", element: <Guide /> },
      { path: "*", element: <NotFound /> },
    ],
  },
]);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);
