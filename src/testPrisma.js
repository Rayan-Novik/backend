import sharedPrisma from './config/prisma.js';
const prisma = sharedPrisma; // conexão única compartilhada (config/prisma.js)

console.log(Object.keys(prisma));
