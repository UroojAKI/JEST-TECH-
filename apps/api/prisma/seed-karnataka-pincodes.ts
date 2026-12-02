import * as fs from 'fs';
import * as path from 'path';

export interface KarnatakaPincodeRecord {
  pincode: string;
  city: string;
  district: string;
  state: string;
  postOfficesCount: number;
  primaryOffice: string;
  officeNames: string[];
}

export function loadCleanKarnatakaPincodes(): KarnatakaPincodeRecord[] {
  const csvPath = path.join(__dirname, 'data', 'karnataka_pincodes_master.csv');
  if (!fs.existsSync(csvPath)) {
    throw new Error(`Karnataka pincodes master data file not found at: ${csvPath}`);
  }
  const content = fs.readFileSync(csvPath, 'utf8');
  const lines = content.split('\n').filter((l) => l.trim().length > 0);

  const records: KarnatakaPincodeRecord[] = [];
  // Skip header: pincode,city,district,state,post_offices_count,primary_office,all_office_names
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    const match = line.match(/^"([^"]+)","([^"]+)","([^"]+)","([^"]+)",(\d+),"([^"]+)","([^"]+)"$/);
    if (match) {
      const [, pincode, city, district, state, count, primaryOffice, allOffices] = match;
      records.push({
        pincode,
        city,
        district,
        state,
        postOfficesCount: parseInt(count, 10),
        primaryOffice,
        officeNames: allOffices.split('; ').map((s) => s.trim()).filter(Boolean),
      });
    }
  }
  return records;
}

/**
 * Authoritative seed runner for PostgreSQL
 */
export async function seedKarnatakaPincodes(prisma: any) {
  const records = loadCleanKarnatakaPincodes();
  console.log(`Starting bulk import of ${records.length} authentic Karnataka PIN codes into PostgreSQL...`);

  const batchSize = 100;
  let importedCount = 0;

  for (let i = 0; i < records.length; i += batchSize) {
    const chunk = records.slice(i, i + batchSize);
    await Promise.all(
      chunk.map((r) =>
        prisma.karnatakaPincodeMaster.upsert({
          where: { pincode: r.pincode },
          update: {
            city: r.city,
            district: r.district,
            state: r.state,
            officeNames: r.officeNames,
            taluk: r.district,
            isActive: true,
          },
          create: {
            pincode: r.pincode,
            city: r.city,
            district: r.district,
            state: r.state,
            officeNames: r.officeNames,
            taluk: r.district,
            isActive: true,
          },
        })
      )
    );
    importedCount += chunk.length;
    if (importedCount % 500 === 0 || importedCount === records.length) {
      console.log(`- Progress: ${importedCount} / ${records.length} PIN codes seeded`);
    }
  }

  console.log(`✅ Successfully seeded all ${importedCount} Karnataka PIN code master records.`);
  return importedCount;
}

if (require.main === module) {
  require('dotenv').config();
  const { PrismaClient } = require('@prisma/client');
  const client = new PrismaClient();
  (async () => {
    const existingCount = await client.karnatakaPincodeMaster.count();
    if (existingCount > 0 && !process.argv.includes('--force')) {
      console.log(`✅ Karnataka PIN code master already populated (${existingCount} records). Skipping seed (pass --force to re-upsert).`);
      return;
    }
    await seedKarnatakaPincodes(client);
  })()
    .catch((err: any) => {
      console.error('Error seeding Karnataka pincodes:', err);
      process.exit(1);
    })
    .finally(() => client.$disconnect());
}
