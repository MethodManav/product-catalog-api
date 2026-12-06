import { connectDatabase, disconnectDatabase } from '../src/config/db';
import { Product } from '../src/models/Product';
import { logger } from '../src/utils/logger';

export const SAMPLE_PRODUCTS = [
  {
    name: 'Mechanical Keyboard 75%',
    description: 'Compact hot-swappable mechanical keyboard with tactile switches and aluminum frame.',
    price: 129.99,
    category: 'electronics',
    stock: 42,
    isActive: true,
  },
  {
    name: 'Ergonomic Wireless Mouse',
    description: 'Sculpted vertical wireless mouse with adjustable DPI and USB-C fast charging.',
    price: 59.5,
    category: 'electronics',
    stock: 75,
    isActive: true,
  },
  {
    name: '27-Inch 4K IPS Monitor',
    description: 'Color-accurate 4K UHD IPS display with 99% sRGB coverage and USB-C power delivery.',
    price: 389.0,
    category: 'electronics',
    stock: 18,
    isActive: true,
  },
  {
    name: 'USB-C 10-in-1 Docking Station',
    description: 'Dual HDMI docking station with Gigabit Ethernet, SD card reader, and 100W pass-through.',
    price: 79.99,
    category: 'accessories',
    stock: 64,
    isActive: true,
  },
  {
    name: 'Braided Thunderbolt 4 Cable',
    description: '1.5-meter braided cable supporting 40Gbps data transfer and 240W charging.',
    price: 29.99,
    category: 'accessories',
    stock: 150,
    isActive: true,
  },
  {
    name: 'Aluminum Laptop Stand',
    description: 'Foldable ventilated aluminum stand raising laptops up to 17 inches to eye level.',
    price: 39.95,
    category: 'accessories',
    stock: 90,
    isActive: true,
  },
  {
    name: 'Active Noise-Canceling Headphones',
    description: 'Over-ear wireless headphones with hybrid ANC, 35-hour battery life, and multipoint pairing.',
    price: 219.0,
    category: 'audio',
    stock: 30,
    isActive: true,
  },
  {
    name: 'USB Studio Condenser Microphone',
    description: 'Cardioid USB microphone with built-in pop filter, gain dial, and zero-latency monitoring.',
    price: 109.0,
    category: 'audio',
    stock: 27,
    isActive: true,
  },
  {
    name: 'Compact Desktop Bookshelf Speakers',
    description: 'Powered stereo speakers with Bluetooth 5.3 and optical input for clear studio playback.',
    price: 149.99,
    category: 'audio',
    stock: 22,
    isActive: true,
  },
  {
    name: 'Standing Desk Converter',
    description: 'Dual-tier pneumatic sit-stand desk riser supporting dual monitors up to 35 lbs.',
    price: 179.0,
    category: 'office',
    stock: 14,
    isActive: true,
  },
  {
    name: 'Mesh Ergonomic Office Chair',
    description: 'Breathable lumbar-support office chair with adjustable armrests and tilt lock.',
    price: 299.0,
    category: 'office',
    stock: 11,
    isActive: true,
  },
  {
    name: 'LED Monitor Light Bar',
    description: 'Asymmetric desk lamp mounting atop monitors to illuminate the workspace without screen glare.',
    price: 49.99,
    category: 'office',
    stock: 55,
    isActive: true,
  },
  {
    name: 'Wool Felt Desk Mat',
    description: 'Extra-large 900x400mm desk pad protecting surfaces and dampening keyboard acoustics.',
    price: 24.5,
    category: 'office',
    stock: 110,
    isActive: true,
  },
  {
    name: 'Smart Wi-Fi Power Strip',
    description: '4-outlet surge-protected smart strip with 3 USB ports and per-outlet scheduling.',
    price: 34.99,
    category: 'home',
    stock: 68,
    isActive: true,
  },
  {
    name: 'HEPA Desktop Air Purifier',
    description: 'Quiet 3-stage true HEPA air purifier suitable for home offices and bedrooms.',
    price: 89.0,
    category: 'home',
    stock: 25,
    isActive: true,
  },
  {
    name: 'Insulated Stainless Travel Mug',
    description: '16oz double-wall vacuum-insulated mug with leak-resistant flip lid.',
    price: 22.0,
    category: 'home',
    stock: 130,
    isActive: true,
  },
  {
    name: '1080p Autofocus Webcam',
    description: 'Full HD webcam with dual stereo mics, low-light correction, and physical privacy shutter.',
    price: 64.99,
    category: 'electronics',
    stock: 46,
    isActive: true,
  },
  {
    name: 'Portable NVMe SSD 1TB',
    description: 'Pocket-sized rugged 1TB USB 3.2 Gen 2 external SSD with read speeds up to 1050 MB/s.',
    price: 94.99,
    category: 'electronics',
    stock: 38,
    isActive: true,
  },
  {
    name: '65W GaN Dual-Port Charger',
    description: 'Compact gallium nitride wall charger with dual USB-C ports for laptops and phones.',
    price: 42.0,
    category: 'accessories',
    stock: 85,
    isActive: true,
  },
  {
    name: 'Magnetic Cable Organizer Set',
    description: 'Weighted desk anchor and three magnetic clips keeping charging cables within reach.',
    price: 16.99,
    category: 'accessories',
    stock: 200,
    isActive: true,
  },
  {
    name: 'Wireless Lavalier Microphone Kit',
    description: 'Clip-on dual wireless mic system with compact charging case for mobile recording.',
    price: 84.5,
    category: 'audio',
    stock: 19,
    isActive: true,
  },
  {
    name: 'Under-Desk Cable Management Tray',
    description: 'Clamp-on steel wire tray hiding power bricks and routing cords cleanly beneath desks.',
    price: 31.0,
    category: 'office',
    stock: 48,
    isActive: true,
  },
  {
    name: 'Digital Desk Clock with Hygrometer',
    description: 'Minimalist e-ink desk display showing time, ambient temperature, and humidity.',
    price: 27.99,
    category: 'home',
    stock: 72,
    isActive: true,
  },
  {
    name: '2024 Legacy Mechanical Keypad',
    description: 'Discontinued programmable 20-key macro pad kept in catalog for archive reference.',
    price: 44.0,
    category: 'electronics',
    stock: 0,
    isActive: false,
  },
  {
    name: 'First-Gen Webcam Mount',
    description: 'Older plastic monitor clip superseded by the aluminum articulated webcam arm.',
    price: 12.5,
    category: 'accessories',
    stock: 0,
    isActive: false,
  },
];

async function runSeed(): Promise<void> {
  const ifEmpty = process.argv.includes('--if-empty');

  await connectDatabase();

  if (ifEmpty) {
    const existingCount = await Product.countDocuments();
    if (existingCount > 0) {
      logger.info(`Skipping seed because ${existingCount} products already exist (--if-empty)`);
      await disconnectDatabase();
      return;
    }
  } else {
    await Product.deleteMany({});
  }

  const inserted = await Product.insertMany(SAMPLE_PRODUCTS);
  logger.info(`Seeded ${inserted.length} sample products`);

  if (inserted.length > 0) {
    console.log(`Sample product ID for quick testing: ${inserted[0]._id.toString()}`);
  }

  await disconnectDatabase();
}

if (require.main === module) {
  runSeed().catch(async (err) => {
    const message = err instanceof Error ? err.message : String(err);
    logger.error('Seed script failed', { message });
    await disconnectDatabase();
    process.exit(1);
  });
}

