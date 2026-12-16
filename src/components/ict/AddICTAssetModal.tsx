"use client";

import React, { useState, useEffect, useMemo } from 'react';
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import Modal from '@/components/ui/Modal';
import { Save, Layers, User, ListPlus } from 'lucide-react';
import { ICTAsset, ICTCategory, ICTStatus } from '@/types/ict';
import { sanitizeDocument } from '@/utils/firestoreSanitize';

interface AddICTAssetModalProps {
  isOpen: boolean;
  onClose: () => void;
  onAdd: (asset: ICTAsset) => void;
  onAddBatch?: (assets: ICTAsset[]) => void;
}

type AddMode = 'single' | 'batch';

const CATEGORY_OPTIONS: Array<{ value: ICTCategory; label: string }> = [
  { value: "Laptops", label: "Laptops" },
  { value: "Tablets", label: "Tablets" },
  { value: "Projectors", label: "Projectors" },
  { value: "Networking", label: "Networking" },
  { value: "Printers", label: "Printers" },
  { value: "Other", label: "Other ICT Hardware" },
];

const BATCH_STATUS_OPTIONS: Array<{ value: ICTStatus; label: string }> = [
  { value: "Active", label: "Active / Operational" },
  { value: "In Maintenance", label: "Needs Repair" },
  { value: "Decommissioned", label: "Decommissioned" },
];

const MAX_BATCH_QUANTITY = 500;

const clampInt = (value: number, min: number, max: number) => {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.floor(value)));
};

const padSequence = (n: number, width: number) => String(n).padStart(width, '0');

const cleanText = (value: string, fallback = '') =>
  String(value ?? '').replace(/\s+/g, ' ').trim() || fallback;

const makeUniqueId = (prefix: string, index: number) => {
  const randomPart = typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID().replace(/-/g, '').slice(0, 8)
    : Math.random().toString(36).slice(2, 10);
  return `${prefix}-${Date.now()}-${index}-${randomPart}`;
};

const AddICTAssetModal = ({ isOpen, onClose, onAdd, onAddBatch }: AddICTAssetModalProps) => {
  const [mode, setMode] = useState<AddMode>('single');

  const [formData, setFormData] = useState({
    assetTag: "",
    name: "",
    category: "Laptops" as ICTCategory,
    // No pre-filled location: the lab count derives strictly from
    // locations the user actually enters on real records.
    location: "",
    quantity: 1,
    isBulk: false,
    serialNumbers: [] as string[]
  });

  const [batchData, setBatchData] = useState({
    // No pre-filled base name: batch names come only from user entry.
    baseName: "",
    startNumber: 1,
    quantity: 10,
    category: "Laptops" as ICTCategory,
    status: "Active" as ICTStatus,
    location: "",
    assetTagPrefix: "",
    serialPrefix: "",
  });

  const [batchError, setBatchError] = useState("");

  const categoryOptions = CATEGORY_OPTIONS;

  const requiresSerial = useMemo(() => {
    const serialCategories = ["Laptops", "Tablets", "Projectors"];
    return serialCategories.includes(formData.category);
  }, [formData.category]);

  // Update serialNumbers array when quantity changes (single mode only).
  useEffect(() => {
    if (mode !== 'single') return;
    const arr = new Array(formData.quantity).fill("");
    setFormData(prev => ({ ...prev, serialNumbers: arr }));
  }, [formData.quantity, mode]);

  const handleSerialChange = (index: number, value: string) => {
    const arr = [...formData.serialNumbers];
    arr[index] = value;
    setFormData(prev => ({ ...prev, serialNumbers: arr }));
  };

  const handleCategoryChange = (val: ICTCategory) => {
    setFormData(prev => ({
      ...prev,
      category: val,
      isBulk: false,
      quantity: 1,
      serialNumbers: []
    }));
  };

  const resetForms = () => {
    setFormData({
      assetTag: "",
      name: "",
      category: "Laptops",
      location: "",
      quantity: 1,
      isBulk: false,
      serialNumbers: []
    });
    setBatchData({
      baseName: "",
      startNumber: 1,
      quantity: 10,
      category: "Laptops",
      status: "Active",
      location: "",
      assetTagPrefix: "",
      serialPrefix: "",
    });
    setBatchError("");
    setMode('single');
  };

  const handleClose = () => {
    onClose();
    resetForms();
  };

  const handleSubmit = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (mode === 'batch') {
      handleBatchSubmit();
      return;
    }

    const trimmedTag = cleanText(formData.assetTag);
    const trimmedName = cleanText(formData.name);

    if (!trimmedTag || !trimmedName) {
      alert("Please enter both an Asset Tag ID and a Device Name / Model.");
      return;
    }

    try {
      const asset: ICTAsset = {
        id: `ict-${Date.now()}`,
        assetTag: trimmedTag,
        name: trimmedName,
        category: formData.category,
        serialNumber: formData.isBulk ? "" : (formData.serialNumbers.length > 0 ? cleanText(formData.serialNumbers[0]) : ""),
        status: "Active" as ICTStatus,
        location: cleanText(formData.location),
        assignedId: "",
        assignedTo: ""
      };

      onAdd(asset);
      onClose();
      resetForms();
    } catch (err) {
      console.error('[AddICTAssetModal] Save failed:', err);
      alert("Could not save asset. Please check fields and try again.");
    }
  };

  const batchPreview = useMemo(() => {
    const baseName = cleanText(batchData.baseName);
    const start = clampInt(batchData.startNumber, 0, 999999);
    const quantity = clampInt(batchData.quantity, 1, MAX_BATCH_QUANTITY);
    const end = start + quantity - 1;
    const width = Math.max(2, String(end).length);
    // No invented preview name: until the user types a base name the
    // preview shows the sequence only, never a fabricated device name.
    const first = baseName ? `${baseName} ${padSequence(start, width)}` : padSequence(start, width);
    const last = baseName ? `${baseName} ${padSequence(end, width)}` : padSequence(end, width);
    return { first, last, quantity, start, end };
  }, [batchData.baseName, batchData.startNumber, batchData.quantity]);

  const handleBatchSubmit = () => {
    const baseName = cleanText(batchData.baseName);
    if (!baseName) {
      setBatchError('Enter a base name/prefix, e.g. "Student Chromebook".');
      return;
    }

    const quantity = clampInt(batchData.quantity, 1, MAX_BATCH_QUANTITY);
    const startNumber = clampInt(batchData.startNumber, 0, 999999);
    const endNumber = startNumber + quantity - 1;
    const width = Math.max(2, String(endNumber).length);
    const location = cleanText(batchData.location);
    const tagPrefix = cleanText(batchData.assetTagPrefix).toUpperCase();
    const serialPrefix = cleanText(batchData.serialPrefix).toUpperCase();

    const assets: ICTAsset[] = Array.from({ length: quantity }, (_, index) => {
      const sequence = startNumber + index;
      const padded = padSequence(sequence, width);
      const rawAsset: ICTAsset = {
        id: makeUniqueId('ict-batch', index),
        assetTag: tagPrefix ? `${tagPrefix}-${padded}` : `ICT-${padded}`,
        name: `${baseName} ${padded}`,
        category: batchData.category,
        serialNumber: serialPrefix ? `${serialPrefix}-${padded}` : '',
        status: batchData.status,
        location,
        assignedTo: '',
      };

      // Keep every generated field plain, finite, and Firestore-safe before
      // it reaches local state/storage or any later sync payload.
      return sanitizeDocument(rawAsset, 'ict-batch-asset') as ICTAsset;
    });

    if (onAddBatch) {
      onAddBatch(assets);
    } else {
      assets.forEach((asset) => onAdd(asset));
    }

    onClose();
    resetForms();
  };

  const renderSerialFields = () => {
    if (formData.quantity === 1) {
      return (
        <div className="space-y-1.5">
          <Label className="text-xs font-black uppercase text-slate-400 tracking-widest">Serial Number (S/N)</Label>
          <Input
            value={formData.serialNumbers[0] || ""}
            onChange={(e) => handleSerialChange(0, e.target.value)}
            placeholder="e.g. CND12345XYZ"
            className="rounded-xl h-12 bg-slate-50 border-none font-bold"
          />
        </div>
      );
    }
    return (
      <div className="space-y-1.5">
        <Label className="text-xs font-black uppercase text-slate-400 tracking-widest">Serial Numbers</Label>
        <p className="text-xs text-slate-500 font-medium">Enter one serial number per device (up to {formData.quantity} units).</p>
        <div className="grid grid-cols-2 gap-2">
          {Array.from({ length: formData.quantity }, (_, i) => (
            <Input
              key={i}
              type="text"
              value={formData.serialNumbers[i] || ""}
              onChange={(e) => handleSerialChange(i, e.target.value)}
              placeholder={`S/N #${i + 1}`}
              className="rounded-xl h-10 bg-slate-50 border-none font-bold text-sm"
            />
          ))}
        </div>
      </div>
    );
  };

  const renderModeToggle = () => (
    <div className="grid grid-cols-2 gap-2 rounded-2xl bg-slate-100 p-1.5" role="tablist" aria-label="Asset entry mode">
      <Button
        type="button"
        variant="ghost"
        onClick={() => { setMode('single'); setBatchError(''); }}
        className={mode === 'single'
          ? 'rounded-xl bg-white shadow-sm font-bold text-indigo-700 hover:bg-white'
          : 'rounded-xl font-bold text-slate-500 hover:bg-white/60'}
        aria-pressed={mode === 'single'}
      >
        <User size={16} /> Single Device
      </Button>
      <Button
        type="button"
        variant="ghost"
        onClick={() => { setMode('batch'); setBatchError(''); }}
        className={mode === 'batch'
          ? 'rounded-xl bg-white shadow-sm font-bold text-indigo-700 hover:bg-white'
          : 'rounded-xl font-bold text-slate-500 hover:bg-white/60'}
        aria-pressed={mode === 'batch'}
      >
        <Layers size={16} /> Batch Add
      </Button>
    </div>
  );

  const renderBatchForm = () => (
    <div className="space-y-4">
      <div className="rounded-2xl bg-indigo-50 border border-indigo-100 p-4">
        <p className="text-sm font-bold text-indigo-900 flex items-center gap-2">
          <ListPlus size={16} /> Sequential Batch Add
        </p>
        <p className="text-xs text-indigo-700 mt-1">
          Fill this once to create many distinct devices instantly — no full form per unit.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="space-y-1.5 md:col-span-2">
          <Label className="text-xs font-black uppercase text-slate-400 tracking-widest">Base Name / Prefix</Label>
          <Input
            value={batchData.baseName}
            onChange={(e) => setBatchData({ ...batchData, baseName: e.target.value })}
            placeholder="e.g. Student Chromebook"
            className="rounded-xl h-12 bg-slate-50 border-none font-bold"
          />
          <p className="text-[11px] text-slate-400 font-medium">
            {cleanText(batchData.baseName)
              ? `Preview: ${batchPreview.first} … ${batchPreview.last}`
              : 'Enter a base name to preview the generated device names.'}
          </p>
        </div>

        <div className="space-y-1.5">
          <Label className="text-xs font-black uppercase text-slate-400 tracking-widest">Starting Number</Label>
          <Input
            type="number"
            min="0"
            step="1"
            value={batchData.startNumber}
            onChange={(e) => setBatchData({ ...batchData, startNumber: parseInt(e.target.value) || 0 })}
            className="rounded-xl h-12 bg-slate-50 border-none font-bold"
          />
        </div>
        <div className="space-y-1.5">
          <Label className="text-xs font-black uppercase text-slate-400 tracking-widest">Quantity / Count</Label>
          <Input
            type="number"
            min="1"
            max={MAX_BATCH_QUANTITY}
            step="1"
            value={batchData.quantity}
            onChange={(e) => setBatchData({ ...batchData, quantity: clampInt(parseInt(e.target.value) || 1, 1, MAX_BATCH_QUANTITY) })}
            className="rounded-xl h-12 bg-slate-50 border-none font-bold"
          />
          <p className="text-[11px] text-slate-400 font-medium">Creates {batchPreview.quantity} devices ({batchPreview.start}–{batchPreview.end}).</p>
        </div>

        <div className="space-y-1.5">
          <Label className="text-xs font-black uppercase text-slate-400 tracking-widest">Category</Label>
          <Select value={batchData.category} onValueChange={(val: ICTCategory) => setBatchData({ ...batchData, category: val })}>
            <SelectTrigger className="h-12 rounded-xl bg-slate-50 border-none font-bold"><SelectValue /></SelectTrigger>
            <SelectContent className="rounded-2xl">
              {categoryOptions.map(c => (
                <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label className="text-xs font-black uppercase text-slate-400 tracking-widest">Status</Label>
          <Select value={batchData.status} onValueChange={(val: ICTStatus) => setBatchData({ ...batchData, status: val })}>
            <SelectTrigger className="h-12 rounded-xl bg-slate-50 border-none font-bold"><SelectValue /></SelectTrigger>
            <SelectContent className="rounded-2xl">
              {BATCH_STATUS_OPTIONS.map(s => (
                <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1.5">
          <Label className="text-xs font-black uppercase text-slate-400 tracking-widest">Lab / Location (optional)</Label>
          <Input
            value={batchData.location}
            onChange={(e) => setBatchData({ ...batchData, location: e.target.value })}
            placeholder="e.g. Computer Lab 1"
            className="rounded-xl h-12 bg-slate-50 border-none font-bold"
          />
        </div>
        <div className="space-y-1.5">
          <Label className="text-xs font-black uppercase text-slate-400 tracking-widest">Asset Tag Prefix (optional)</Label>
          <Input
            value={batchData.assetTagPrefix}
            onChange={(e) => setBatchData({ ...batchData, assetTagPrefix: e.target.value.toUpperCase() })}
            placeholder="e.g. ICT-CB"
            className="rounded-xl h-12 bg-slate-50 border-none font-bold"
          />
          <p className="text-[11px] text-slate-400 font-medium">Blank uses ICT-01, ICT-02…</p>
        </div>

        <div className="space-y-1.5 md:col-span-2">
          <Label className="text-xs font-black uppercase text-slate-400 tracking-widest">Serial Prefix (optional)</Label>
          <Input
            value={batchData.serialPrefix}
            onChange={(e) => setBatchData({ ...batchData, serialPrefix: e.target.value.toUpperCase() })}
            placeholder="e.g. CB2026 — leave blank if serials are captured later"
            className="rounded-xl h-12 bg-slate-50 border-none font-bold"
          />
        </div>
      </div>

      {batchError && (
        <p className="text-sm font-bold text-rose-600 bg-rose-50 border border-rose-100 rounded-xl px-4 py-3">{batchError}</p>
      )}
    </div>
  );

  const renderSingleForm = () => (
    <>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="space-y-1.5">
          <Label className="text-xs font-black uppercase text-slate-400 tracking-widest">Asset Tag ID</Label>
          <Input
            value={formData.assetTag}
            onChange={(e) => setFormData({ ...formData, assetTag: e.target.value.toUpperCase() })}
            placeholder="e.g. ICT-LP-001"
            className="rounded-xl h-12 bg-slate-50 border-none font-bold"
          />
        </div>
        <div className="space-y-1.5">
          <Label className="text-xs font-black uppercase text-slate-400 tracking-widest">Category</Label>
          <Select value={formData.category} onValueChange={(val: any) => handleCategoryChange(val)}>
            <SelectTrigger className="h-12 rounded-xl bg-slate-50 border-none font-bold"><SelectValue /></SelectTrigger>
            <SelectContent className="rounded-2xl">
              {categoryOptions.map(c => (
                <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="space-y-1.5">
          <Label className="text-xs font-black uppercase text-slate-400 tracking-widest">Device Name / Model</Label>
          <Input
            value={formData.name}
            onChange={(e) => setFormData({ ...formData, name: e.target.value })}
            placeholder="e.g. HP ProBook 450 G8"
            className="rounded-xl h-12 bg-slate-50 border-none font-bold"
          />
        </div>
        <div className="space-y-1.5">
          <Label className="text-xs font-black uppercase text-slate-400 tracking-widest">Storage Location</Label>
          <Input
            value={formData.location}
            onChange={(e) => setFormData({ ...formData, location: e.target.value })}
            placeholder="e.g. Computer Lab 1, Server Room"
            className="rounded-xl h-12 bg-slate-50 border-none font-bold"
          />
        </div>
      </div>

      {/* Quantity + Bulk Toggle Row */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
        <div className="space-y-1.5">
          <Label className="text-xs font-black uppercase text-slate-400 tracking-widest">QUANTITY</Label>
          <Input
            type="number"
            min="1"
            value={formData.quantity}
            onChange={(e) => setFormData({ ...formData, quantity: parseInt(e.target.value) || 1 })}
            step="1"
            className="rounded-xl h-12 bg-slate-50 border-none font-bold"
          />
        </div>
        <div className="space-y-1.5">
          <Label className="text-xs font-black uppercase text-slate-400 tracking-widest">Asset Type</Label>
          <div className="flex items-center gap-2">
            <Input
              type="checkbox"
              checked={formData.isBulk}
              onChange={() => setFormData(prev => ({ ...prev, isBulk: !prev.isBulk }))}
              className="rounded-xl h-4 w-4 bg-slate-200 border-slate-400 focus:ring-2 focus:ring-indigo-500"
            />
            <span className="text-xs font-medium text-slate-500">
              Non-Serialized / Bulk Asset
            </span>
          </div>
          <p className="text-[10px] text-slate-500 font-medium">
            When checked, serial numbers are not required. Items registered by quantity and location only.
          </p>
        </div>
      </div>

      {/* Conditional Serial Number Fields */}
      {requiresSerial && !formData.isBulk && (
        <div className="space-y-1.5">
          {renderSerialFields()}
        </div>
      )}

      {formData.isBulk && (
        <div className="space-y-1.5 pt-2">
          <Label className="text-xs font-black uppercase text-slate-400 tracking-widest">Notes</Label>
          <p className="text-xs text-slate-500 font-medium">
            Items registered by quantity and location. Serial numbers not tracked for bulk consumables.
          </p>
        </div>
      )}
    </>
  );

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      title="Register ICT Hardware"
      description={mode === 'batch'
        ? 'Create multiple ICT devices at once with sequential names and tags.'
        : 'Enter device specifications and identifying serial numbers.'}
      footer={
        <div className="flex gap-2 justify-end w-full">
          <Button variant="ghost" onClick={handleClose} className="rounded-xl font-bold">Cancel</Button>
          <Button onClick={handleSubmit} className="rounded-xl bg-indigo-600 hover:bg-indigo-700 font-bold px-8 shadow-lg shadow-indigo-100 gap-2 text-white">
            <Save size={18} /> {mode === 'batch' ? `Add ${batchPreview.quantity} Devices` : 'Save Asset'}
          </Button>
        </div>
      }
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {renderModeToggle()}
        {mode === 'batch' ? renderBatchForm() : renderSingleForm()}
      </form>
    </Modal>
  );
};

export default AddICTAssetModal;
