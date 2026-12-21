# NPS Intelligent Service Hub

Interactive, frontend-only prototype for Networths Professional Services (NPS). The visual identity uses the supplied Networths logo and a gold, charcoal and white colour palette.

## Run locally

No package installation, build process, paid API or backend configuration is needed.

1. Clone or download this repository.
2. From the repository root, start a static web server:

   ```bash
   python -m http.server 8000
   ```

3. Open <http://localhost:8000> in your browser.

Alternatively, open `index.html` directly in a modern web browser. Serving it over HTTP is recommended for consistent browser storage behaviour.

## Prototype features

- Responsive overview and searchable service catalogue with service details.
- Simulated AI assistant using local keyword-based service matching.
- Service request form with fictional example details, validation and confirmation.
- Demo staff dashboard with local request records, search, filtering, status updates, and CSV export.

## Repository structure

- `index.html` — HTML and responsive styles.
- `app.js` — Catalogue, recommendation simulation, navigation, requests, and dashboard interactions.
- `networths-logo.webp` — Original Networths logo provided for this project.

## Important limitations

This is a frontend demonstration only. It does not make real AI calls, send emails, authenticate staff, or create records in a shared database. Requests are stored in the browser's local storage; use fictional information only. The proposed service catalogue requires management approval. Typography is provisional until corporate website specifications are supplied.

The next phase is backend integration, authenticated staff access, an approved service knowledge base, real AI recommendations, and notification automation.

## Deployment

Serve the three frontend files together from the root of any static web host, or place them in a dedicated subdirectory of the corporate website. No server-side runtime is needed for the demonstration.
