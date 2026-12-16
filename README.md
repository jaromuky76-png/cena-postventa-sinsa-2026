# Cena de Fin de Año 2026 · Postventa SINSA (Parrilla Volcánica)

Invitación interactiva optimizada para celular (WhatsApp), selección de menú (*Paquete Plus*), asignación aleatoria **sin repetición** de números de rifa del **1 al 19**, tómbola privada con clave y exportación a **Excel (`.xlsx`)** de 3 hojas.

## Clave de Organizador
- Clave por defecto: `2026` (puedes cambiarla en `public/config.js` antes de subir a GitHub).

## Despliegue en GitHub + Render (Paso a paso)

### 1. Subir a GitHub
Desde esta carpeta (`cena-postventa-2026`):
```bash
git remote add origin https://github.com/TU_USUARIO/cena-postventa-2026.git
git branch -M main
git push -u origin main
```

### 2. Crear el servicio en Render
1. Entra a [dashboard.render.com](https://dashboard.render.com) → **New +** → **Web Service** (o **Blueprint** usando `render.yaml`).
2. Conecta tu repositorio `cena-postventa-2026` de GitHub.
3. Configura:
   - **Runtime:** `Node`
   - **Build Command:** *(déjalo vacío)*
   - **Start Command:** `node server.js`
4. **Muy importante sobre persistencia en Render Free:**
   - En el plan gratuito de Render, si el servicio se suspende tras 15 min sin visitas, el disco local (`data/confirmations.json`) se reinicia.
   - Para evitar perder confirmaciones en Render Free, crea una base gratuita en [upstash.com](https://upstash.com) (Redis) y pega en **Render → Environment Variables**:
     - `UPSTASH_REDIS_REST_URL`
     - `UPSTASH_REDIS_REST_TOKEN`
   - O bien usa un **Render Disk** montado en `/var/data` con la variable `DATA_DIR=/var/data`.

## Ejecución local
```bash
node server.js
```
Abre `http://localhost:3000`.
