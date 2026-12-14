import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DocumentChecklist } from './DocumentChecklist';

describe('DocumentChecklist multi-file batch drag-drop upload', () => {
  it('accepts multiple batch files into tray and assigns via click or slot drop', () => {
    const onDocChange = vi.fn();
    const onQuoteFileChange = vi.fn();

    render(
      <DocumentChecklist
        category="PRIVATE_CAR"
        policyType="PACKAGE"
        uploadedDocs={[]}
        onDocChange={onDocChange}
        quoteFile={null}
        onQuoteFileChange={onQuoteFileChange}
      />,
    );

    const file1 = new File(['rc-bytes'], 'rc-copy.pdf', { type: 'application/pdf' });
    const file2 = new File(['quote-bytes'], 'insurer-quote.pdf', { type: 'application/pdf' });

    const batchInput = document.querySelector('input[type="file"][multiple]') as HTMLInputElement;
    expect(batchInput).toBeTruthy();

    fireEvent.change(batchInput, { target: { files: [file1, file2] } });

    expect(screen.getByText(/Uploaded Files Tray \(2 files\)/i)).toBeInTheDocument();
    expect(screen.getByText('rc-copy.pdf')).toBeInTheDocument();
    expect(screen.getByText('insurer-quote.pdf')).toBeInTheDocument();

    // Select file2 and click Insurer Quote slot
    fireEvent.click(screen.getByText('insurer-quote.pdf'));
    fireEvent.click(screen.getByText(/Click to assign selected file as Insurer Quote PDF/i));
    expect(onQuoteFileChange).toHaveBeenCalledWith(file2);
  });
});
