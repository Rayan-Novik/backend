import 'dotenv/config';
import { server } from './app.js'; 
import { initCron } from './services/cronManager.js';
import { iniciarWhatsappMarketing } from './services/marketing/zapoMarketing.js';
import { iniciarFilaDisparos } from './services/marketing/disparosMarketing.js';
import { publicarAgendados } from './services/marketing/metaMarketing.js';

const PORT = process.env.SERVER_PORT || 5000;

// ✅ Use server.listen (NÃO app.listen) para suportar Socket.io
server.listen(PORT, async () => {
  console.log(`\n🚀 Servidor e Socket rodando com sucesso na porta ${PORT}`);
  console.log(`🔗 Link local: http://127.0.0.1:${PORT}`);
  
  // 🔥 1. INICIA O AGENDADOR (CRON JOBS)
  initCron();

  // 📣 Marketing da Gestão SaaS: WhatsApp (Zapo), fila de disparos e posts agendados da Meta
  iniciarWhatsappMarketing();
  iniciarFilaDisparos();
  setInterval(() => publicarAgendados().catch(() => {}), 60_000);
});