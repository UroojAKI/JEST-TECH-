import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../../database/prisma.service';
import { IncomingCallService } from '../incoming-call.service';
import { RecordingArchiveService } from '../recording-archive.service';
import { ClickToCallService } from '../click-to-call.service';
import { ExotelClient } from '../exotel.client';
import { ExotelWebhookService } from '../exotel-webhook.service';
import { CallHistoryService } from '../call-history.service';
import { BadRequestException, ForbiddenException } from '@nestjs/common';

describe('Telephony & Exotel IVR Integration', () => {
  let incomingCallService: IncomingCallService;
  let clickToCallService: ClickToCallService;
  let exotelWebhookService: ExotelWebhookService;
  let prisma: any;
  let exotelClient: any;
  let recordingArchiveService: any;
  let callHistoryService: any;

  const mockAgent = {
    id: 'agent-uuid-001',
    firstName: 'Priya',
    lastName: 'Sharma',
    phone: '+919876500001',
    deletedAt: null,
  };

  const mockContact = {
    id: 'contact-uuid-001',
    firstName: 'Rahul',
    lastName: 'Verma',
    phone: '+919876500002',
    deletedAt: null,
  };

  const mockLead = {
    id: 'lead-uuid-001',
    leadCode: 'LD-1001',
    title: 'Rahul Comprehensive Motor',
    contactId: 'contact-uuid-001',
    assignedToId: 'agent-uuid-001',
    createdById: 'agent-uuid-001',
    contact: mockContact,
  };

  beforeEach(async () => {
    prisma = {
      callLog: {
        findUnique: jest.fn(),
        findFirst: jest.fn(),
        findMany: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
      },
      user: {
        findFirst: jest.fn(),
        findUnique: jest.fn(),
      },
      contact: {
        findFirst: jest.fn(),
      },
      lead: {
        findFirst: jest.fn(),
        findUnique: jest.fn(),
      },
      quotation: {
        findFirst: jest.fn(),
      },
      healthQuotationCase: {
        findFirst: jest.fn(),
      },
      lifeQuotationCase: {
        findFirst: jest.fn(),
      },
      loanApplicationCase: {
        findFirst: jest.fn(),
      },
      policy: {
        findFirst: jest.fn(),
      },
      agent: {
        findFirst: jest.fn(),
      },
      activity: {
        create: jest.fn(),
      },
    };

    exotelClient = {
      connectCall: jest.fn(),
    };

    recordingArchiveService = {
      expiryFor: jest.fn().mockReturnValue(new Date('2027-11-19')),
      archiveInBackground: jest.fn(),
    };

    callHistoryService = {
      getAuthorizedLead: jest.fn().mockResolvedValue(mockLead),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        IncomingCallService,
        ClickToCallService,
        ExotelWebhookService,
        { provide: PrismaService, useValue: prisma },
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((key: string) => {
              if (key === 'EXOTEL_WEBHOOK_SECRET') return 'test-secret';
              if (key === 'RECORDING_RETENTION_DAYS') return '365';
              return null;
            }),
          },
        },
        { provide: ExotelClient, useValue: exotelClient },
        { provide: RecordingArchiveService, useValue: recordingArchiveService },
        { provide: CallHistoryService, useValue: callHistoryService },
      ],
    }).compile();

    incomingCallService = module.get<IncomingCallService>(IncomingCallService);
    clickToCallService = module.get<ClickToCallService>(ClickToCallService);
    exotelWebhookService = module.get<ExotelWebhookService>(ExotelWebhookService);
  });

  describe('1. Inbound IVR Ringing & Screen Pop (popup event)', () => {
    it('creates a ringing CallLog and matches customer and agent by last 10 digits', async () => {
      prisma.callLog.findUnique.mockResolvedValue(null);
      prisma.user.findFirst.mockResolvedValue(mockAgent);
      prisma.contact.findFirst.mockResolvedValue(mockContact);
      prisma.lead.findFirst.mockResolvedValue(mockLead);
      prisma.callLog.create.mockResolvedValue({ id: 'call-log-1', leadId: mockLead.id });

      await incomingCallService.handle('popup', {
        CallSid: 'EXO-CALL-12345',
        CallFrom: '09876500002', // Customer mobile with leading 0
        DialWhomNumber: '+919876500001', // Agent phone with country code
        Digits: '"1"', // IVR option pressed (Policy renewal)
      });

      // Verify contact lookup by last 10 digits
      expect(prisma.contact.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            OR: [
              { phone: { endsWith: '9876500002' } },
              { alternatePhone: { endsWith: '9876500002' } },
            ],
          }),
        }),
      );

      // Verify agent lookup by last 10 digits
      expect(prisma.user.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            phone: { endsWith: '9876500001' },
          }),
        }),
      );

      // Verify call log created with ringing status and IVR option
      expect(prisma.callLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            providerCallSid: 'EXO-CALL-12345',
            provider: 'EXOTEL',
            callType: 'INBOUND',
            callStatus: 'ringing',
            ivrOption: '1',
            leadId: mockLead.id,
            contactId: mockContact.id,
            userId: mockAgent.id,
          }),
        }),
      );
    });

    it('returns ringing call details for activeForAgent screen popup', async () => {
      prisma.callLog.findMany.mockResolvedValue([
        {
          id: 'call-log-1',
          createdAt: new Date(),
          fromNumber: '+919876500002',
          ivrOption: '1',
          lead: {
            id: mockLead.id,
            leadCode: mockLead.leadCode,
            title: mockLead.title,
            contact: { firstName: 'Rahul', lastName: 'Verma' },
          },
        },
      ]);

      const activePopups = await incomingCallService.activeForAgent(mockAgent.id);

      expect(activePopups).toHaveLength(1);
      expect(activePopups[0]).toEqual({
        id: 'call-log-1',
        createdAt: expect.any(Date),
        fromNumber: '+919876500002',
        ivrOption: '1',
        lead: {
          id: mockLead.id,
          leadCode: 'LD-1001',
          title: 'Rahul Comprehensive Motor',
          customerName: 'Rahul Verma',
        },
      });
    });
  });

  describe('2. Inbound IVR Call Completed (completed event)', () => {
    it('updates call log to completed, saves duration and initiates background audio archiving', async () => {
      prisma.callLog.findUnique.mockResolvedValue({
        id: 'call-log-1',
        leadId: mockLead.id,
        callOutcome: 'INITIATED',
      });
      prisma.user.findFirst.mockResolvedValue(mockAgent);

      await incomingCallService.handle('completed', {
        CallSid: 'EXO-CALL-12345',
        DialCallDuration: '45',
        RecordingUrl: 'https://exotel.com/rec/audio-123.mp3',
        StartTime: '2026-11-19 12:15:00',
        EndTime: '2026-11-19 12:15:45',
      });

      expect(prisma.callLog.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'call-log-1' },
          data: expect.objectContaining({
            callOutcome: 'CONNECTED',
            callStatus: 'completed',
            durationSeconds: 45,
            recordingUrl: 'https://exotel.com/rec/audio-123.mp3',
          }),
        }),
      );

      expect(recordingArchiveService.archiveInBackground).toHaveBeenCalledWith('call-log-1');
    });
  });

  describe('3. Inbound IVR Missed Call (missed event)', () => {
    it('marks call as missed and auto-creates a follow-up callback task for the lead owner', async () => {
      prisma.callLog.findUnique.mockResolvedValue({
        id: 'call-log-2',
        leadId: mockLead.id,
        callOutcome: 'INITIATED',
      });
      prisma.lead.findUnique.mockResolvedValue(mockLead);

      await incomingCallService.handle('missed', {
        CallSid: 'EXO-CALL-MISSED-1',
        CallFrom: '9876500002',
      });

      // Status marked missed
      expect(prisma.callLog.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'call-log-2' },
          data: expect.objectContaining({
            callOutcome: 'NO_ANSWER',
            callStatus: 'missed',
          }),
        }),
      );

      // Auto-task created for agent
      expect(prisma.activity.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            leadId: mockLead.id,
            type: 'CALL',
            subject: 'Call back: missed incoming call',
            assignedToId: mockAgent.id,
          }),
        }),
      );
    });
  });

  describe('4. Outbound Click-To-Call Validation', () => {
    it('throws BadRequestException if lead has no phone number', async () => {
      callHistoryService.getAuthorizedLead.mockResolvedValueOnce({
        id: 'lead-no-phone',
        contact: { phone: null },
      });

      await expect(
        clickToCallService.callLead('lead-no-phone', {
          id: 'agent-1',
          userId: 'agent-1',
          companyId: 'comp-1',
          role: 'AGENT',
        } as any),
      ).rejects.toThrow(BadRequestException);
    });

    it('throws BadRequestException if agent has no mobile number registered', async () => {
      prisma.user.findUnique.mockResolvedValueOnce({ phone: null });

      await expect(
        clickToCallService.callLead('lead-uuid-001', {
          id: 'agent-no-phone',
          userId: 'agent-no-phone',
          companyId: 'comp-1',
          role: 'AGENT',
        } as any),
      ).rejects.toThrow(BadRequestException);
    });

    it('initiates click-to-call bridge and saves initial call log', async () => {
      prisma.user.findUnique.mockResolvedValueOnce({ phone: '+919876500001' });
      prisma.callLog.create.mockResolvedValueOnce({ id: 'call-log-outbound-1' });
      exotelClient.connectCall.mockResolvedValueOnce({ callSid: 'EXO-OUT-001' });

      await clickToCallService.callLead('lead-uuid-001', {
        id: 'agent-1',
        userId: 'agent-1',
        companyId: 'comp-1',
        role: 'AGENT',
      } as any);

      expect(prisma.callLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            leadId: 'lead-uuid-001',
            callType: 'OUTBOUND',
            callOutcome: 'INITIATED',
            provider: 'EXOTEL',
          }),
        }),
      );

      expect(exotelClient.connectCall).toHaveBeenCalledWith(
        expect.objectContaining({
          agentNumber: '+919876500001',
          customerNumber: '+919876500002',
          customField: 'call-log-outbound-1',
        }),
      );
    });

    it('callQuotation dials chosen alternate customer number or assigned agent number', async () => {
      const mockQuotation = {
        id: 'quote-uuid-1',
        leadId: 'lead-uuid-001',
        contactId: 'contact-uuid-001',
        agentId: 'agent-profile-1',
        createdById: 'user-1',
        motorMetadata: {
          proposerDetails: {
            mobileNumber: '9876543210',
            alternateMobileNumber: '9123456789',
          },
        },
        contact: { id: 'contact-uuid-001', phone: '9876543210', alternatePhone: '9123456789' },
        agent: { id: 'agent-profile-1', user: { phone: '9988776655' } },
      };

      prisma.quotation.findFirst.mockResolvedValue(mockQuotation);
      prisma.user.findUnique.mockResolvedValue({ phone: '+919876500001' });
      prisma.callLog.create.mockResolvedValue({ id: 'call-log-q-1' });
      prisma.callLog.update.mockResolvedValue({ id: 'call-log-q-1', providerCallSid: 'EXO-Q-1', callStatus: 'queued' });
      exotelClient.connectCall.mockResolvedValue({ callSid: 'EXO-Q-1', status: 'queued' });

      await clickToCallService.callQuotation(
        'quote-uuid-1',
        { target: 'CUSTOMER', phoneNumber: '9123456789' },
        { id: 'user-1', userId: 'user-1', companyId: 'comp-1', role: 'BACK_OFFICE' } as any,
      );
      expect(exotelClient.connectCall).toHaveBeenCalledWith(
        expect.objectContaining({ customerNumber: '9123456789' }),
      );

      await clickToCallService.callQuotation(
        'quote-uuid-1',
        { target: 'AGENT', phoneNumber: '9988776655' },
        { id: 'user-1', userId: 'user-1', companyId: 'comp-1', role: 'BACK_OFFICE' } as any,
      );
      expect(exotelClient.connectCall).toHaveBeenCalledWith(
        expect.objectContaining({ customerNumber: '9988776655' }),
      );

      await expect(
        clickToCallService.callQuotation(
          'quote-uuid-1',
          { target: 'CUSTOMER', phoneNumber: '9999999999' },
          { id: 'user-1', userId: 'user-1', companyId: 'comp-1', role: 'BACK_OFFICE' } as any,
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('callModuleCase dials Health, Life, or Loan customer (including alternatePhone) or assigned agent', async () => {
      prisma.user.findUnique.mockResolvedValue({ phone: '+919876500001' });
      prisma.callLog.create.mockResolvedValue({ id: 'call-log-case-1' });
      prisma.callLog.update.mockResolvedValue({ id: 'call-log-case-1', providerCallSid: 'EXO-C-1', callStatus: 'queued' });
      exotelClient.connectCall.mockResolvedValue({ callSid: 'EXO-C-1', status: 'queued' });

      prisma.healthQuotationCase.findFirst.mockResolvedValue({
        id: 'hc-1',
        leadId: 'lead-h-1',
        contactId: 'c-h-1',
        agentId: 'ag-1',
        createdById: 'user-1',
        customerSnapshot: { phone: '9800000001' },
        contact: { id: 'c-h-1', phone: '9800000001', alternatePhone: '9800000002' },
        agent: { id: 'ag-1', user: { phone: '9988776600' } },
      });

      await clickToCallService.callModuleCase(
        'HEALTH',
        'hc-1',
        { target: 'CUSTOMER', phoneNumber: '9800000002' },
        { id: 'user-1', userId: 'user-1', companyId: 'comp-1', role: 'BACK_OFFICE' } as any,
      );
      expect(exotelClient.connectCall).toHaveBeenCalledWith(
        expect.objectContaining({ customerNumber: '9800000002' }),
      );

      prisma.lifeQuotationCase.findFirst.mockResolvedValue({
        id: 'lc-1',
        leadId: null,
        contactId: 'c-l-1',
        agentId: 'ag-2',
        createdById: 'user-1',
        customerSnapshot: {},
        contact: { id: 'c-l-1', phone: '9700000001', alternatePhone: null },
        agent: { id: 'ag-2', user: { phone: '9988776611' } },
      });

      await clickToCallService.callModuleCase(
        'LIFE',
        'lc-1',
        { target: 'AGENT' },
        { id: 'user-1', userId: 'user-1', companyId: 'comp-1', role: 'BACK_OFFICE' } as any,
      );
      expect(exotelClient.connectCall).toHaveBeenCalledWith(
        expect.objectContaining({ customerNumber: '9988776611' }),
      );
    });

    it('callPolicy dials renewal policy customer (primary or alternatePhone)', async () => {
      prisma.user.findUnique.mockResolvedValue({ phone: '+919876500001' });
      prisma.callLog.create.mockResolvedValue({ id: 'call-log-pol-1' });
      prisma.callLog.update.mockResolvedValue({ id: 'call-log-pol-1', providerCallSid: 'EXO-P-1', callStatus: 'queued' });
      exotelClient.connectCall.mockResolvedValue({ callSid: 'EXO-P-1', status: 'queued' });

      prisma.policy.findFirst.mockResolvedValue({
        id: 'pol-1',
        leadId: null,
        contactId: 'c-p-1',
        agentId: 'ag-1',
        createdById: 'user-1',
        motorMetadata: {},
        contact: { id: 'c-p-1', phone: '9811111111', alternatePhone: '9822222222' },
        agent: { id: 'ag-1', user: { phone: '9988776600' } },
        quotation: { leadId: 'lead-p-1', motorMetadata: {} },
      });

      await clickToCallService.callPolicy(
        'pol-1',
        { target: 'CUSTOMER', phoneNumber: '9822222222' },
        { id: 'user-1', userId: 'user-1', companyId: 'comp-1', role: 'BACK_OFFICE' } as any,
      );
      expect(exotelClient.connectCall).toHaveBeenCalledWith(
        expect.objectContaining({ customerNumber: '9822222222' }),
      );
    });

    it('callAgent dials registered agent phone for Back Office and forbids regular agents', async () => {
      prisma.agent.findFirst.mockResolvedValue({
        id: 'agent-profile-1',
        user: { id: 'u-agent', phone: '9886343333' },
      });
      prisma.user.findUnique.mockResolvedValue({ phone: '+919876500001' });
      prisma.callLog.create.mockResolvedValue({ id: 'call-log-a-1' });
      prisma.callLog.update.mockResolvedValue({ id: 'call-log-a-1', providerCallSid: 'EXO-A-1', callStatus: 'queued' });
      exotelClient.connectCall.mockResolvedValue({ callSid: 'EXO-A-1', status: 'queued' });

      await clickToCallService.callAgent('agent-profile-1', {
        id: 'user-bo',
        userId: 'user-bo',
        companyId: 'comp-1',
        role: 'BACK_OFFICE',
      } as any);

      expect(exotelClient.connectCall).toHaveBeenCalledWith(
        expect.objectContaining({
          agentNumber: '+919876500001',
          customerNumber: '9886343333',
        }),
      );

      await expect(
        clickToCallService.callAgent('agent-profile-1', {
          id: 'user-agent',
          userId: 'user-agent',
          companyId: 'comp-1',
          role: 'AGENT',
        } as any),
      ).rejects.toThrow(ForbiddenException);
    });
  });
});
