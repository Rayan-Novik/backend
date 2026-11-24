import multer from 'multer';

// Configura o multer para guardar a imagem na memória RAM temporariamente,
// em vez de salvá-la no disco do servidor. Isso é ideal para repassá-la para outro serviço (Imgur).
const storage = multer.memoryStorage();

// Filtro para garantir que apenas arquivos de imagem sejam aceitos
const fileFilter = (req, file, cb) => {
    // 🔒 SEGURANÇA: aceita imagens, mas bloqueia SVG (pode conter script → XSS
    // armazenado quando servido no mesmo domínio).
    const bloqueados = ['image/svg+xml'];
    if (file.mimetype.startsWith('image/') && !bloqueados.includes(file.mimetype)) {
        cb(null, true); // Aceita o arquivo
    } else {
        // Rejeita o arquivo com uma mensagem de erro
        cb({ message: 'Apenas imagens são permitidas (png, jpg, webp). SVG não é aceito.' }, false);
    }
};

const upload = multer({
    storage: storage,
    fileFilter: fileFilter,
    limits: {
        fileSize: 1024 * 1024 * 20 // 🚀 Limite aumentado para 20 MB por imagem
    }
});

export default upload;