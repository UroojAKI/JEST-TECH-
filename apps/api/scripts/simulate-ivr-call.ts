import * as dotenv from 'dotenv';
import * as path from 'path';

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const BASE_URL = process.env.API_BASE_URL || 'http://localhost:4000/api/v1';
const SECRET = process.env.EXOTEL_WEBHOOK_SECRET || 'dev-secret';

const command = process.argv[2] || 'popup';
const callSid = process.argv[3] || `SIM-CALL-${Date.now()}`;
const customerPhone = process.argv[4] || '9876543210';
const agentPhone = process.argv[5] || '9876500001';
const ivrKey = process.argv[6] || '1';

async function run() {
  console.log(`\n📞 [JEST IVR Simulator] Command: ${command.toUpperCase()}`);
  console.log(`- CallSid: ${callSid}`);
  console.log(`- Customer: ${customerPhone}`);
  console.log(`- Agent: ${agentPhone}`);
  console.log(`- IVR Option: ${ivrKey} (1=Renewal, 2=New policy, 3=Claims, 0=Team)`);

  let url: string;
  let body: Record<string, any>;

  if (command === 'popup') {
    url = `${BASE_URL}/telephony/exotel/incoming/popup/${SECRET}/key/${ivrKey}`;
    body = {
      CallSid: callSid,
      CallFrom: customerPhone,
      DialWhomNumber: agentPhone,
      CallType: 'transferred',
    };
  } else if (command === 'completed') {
    url = `${BASE_URL}/telephony/exotel/incoming/completed/${SECRET}`;
    body = {
      CallSid: callSid,
      CallFrom: customerPhone,
      DialWhomNumber: agentPhone,
      Status: 'completed',
      DialCallDuration: '145',
      ConversationDuration: '145',
      StartTime: new Date(Date.now() - 145000).toISOString().replace('T', ' ').slice(0, 19),
      EndTime: new Date().toISOString().replace('T', ' ').slice(0, 19),
    };
  } else if (command === 'missed') {
    url = `${BASE_URL}/telephony/exotel/incoming/missed/${SECRET}`;
    body = {
      CallSid: callSid,
      CallFrom: customerPhone,
      DialWhomNumber: agentPhone,
      Status: 'no-answer',
      DialCallStatus: 'no-answer',
    };
  } else {
    console.error(`Unknown command: ${command}. Use 'popup', 'completed', or 'missed'.`);
    process.exit(1);
  }

  console.log(`Sending webhook to: ${url}`);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });

    const data = await res.json().catch(() => null);
    if (res.ok) {
      console.log(`✅ Success (${res.status}):`, data);
      if (command === 'popup') {
        console.log(`\n🔔 Open the CRM in your browser. The agent associated with ${agentPhone} will see the incoming call popup!`);
      }
    } else {
      console.error(`❌ Request failed (${res.status}):`, data);
    }
  } catch (err: any) {
    console.error(`❌ Connection error: ${err.message}. Ensure the NestJS API is running on ${BASE_URL}`);
  }
}

run();
