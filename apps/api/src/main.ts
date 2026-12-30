import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { configureApp } from './bootstrap';
import { loadConfig } from './config/config';
import { loadLocalEnv } from './config/local-env';

async function main() {
  loadLocalEnv();
  const config = loadConfig();
  const app = await NestFactory.create(AppModule, { bodyParser: true, rawBody: true });
  configureApp(app);
  await app.listen(config.API_PORT, '127.0.0.1');
  new Logger('Bootstrap').log(`API prête sur http://localhost:${config.API_PORT}`);
}

void main();
