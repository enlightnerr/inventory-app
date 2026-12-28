-- One-time: retire the original warehouse-supplies demo catalogue (pallets, tape, gloves, ...)
-- after switching to the food & beverage seed. Run in the Supabase SQL editor after schema.sql
-- and seed.sql. Optional: skip it if you want to keep those items.
--
-- This is a soft delete, the same as deleting in the app: the rows stay with deleted_at set,
-- their stock history is kept, tablets hide them on their next sync, and the Databricks sync
-- carries the deletes through (gone from gold.current_stock, kept in silver). Safe to re-run.

update public.items
set deleted_at = now()
where deleted_at is null
  and id in (
  '402afb47-20e8-5a9d-abfa-f51f1b482260',  -- PAL-4840-WD
  'af1f453c-b000-5ad4-a58a-cb22610a0030',  -- STR-WRAP-18
  'cc41b6a7-596b-5b71-a82b-bc77e0aef6cd',  -- TAPE-PK-48
  '37b0b89c-c046-59fd-a5f4-33555fe41512',  -- BOX-12-12-12
  '7b279d16-0c7a-5c20-a520-4314a20b717c',  -- BOX-18-12-10
  'fc58f32d-7abe-59ae-a6f3-e0df1068e8cb',  -- BOX-24-18-18
  'cc2381fc-7235-5482-a4df-c7de50b6df16',  -- BUB-ROLL-12
  'f0a5ef8a-273d-58bd-a0d3-5777d274bae8',  -- LBL-4X6-500
  'dd25b57e-02b0-58c8-af6c-6138ddc47a2c',  -- GLV-NIT-L
  '9849da10-917a-54a9-aa66-6f8485274c45',  -- GLV-WRK-M
  '64856a15-8373-5e64-a588-4496d578e0ea',  -- VST-HIVIS-XL
  '4ef9585d-dd66-504b-a162-9e7cda81add1',  -- HLM-SAFE-WH
  '0b98d22a-97bf-5bc4-a4cc-eb76e6d6ef8f',  -- GOG-SAFE-CL
  'e7cc5ff3-1512-539d-a7c8-0e0ff2b6ee9a',  -- EAR-PLG-200
  '63e2d6fa-f314-5845-abb3-f8cca3f41989',  -- BAT-AA-24
  'ef4d77a6-b238-5e75-accf-33e28ab0f904',  -- BAT-AAA-24
  '6cab89bc-1076-5db7-a44f-572f497ea7c0',  -- FLS-LED-500
  '4289f609-96fc-5c24-a02a-cb0ec00327b2',  -- EXT-CRD-25
  '05d4529b-2dd6-5338-a3c6-a56857df638c',  -- ZIP-TIE-8-1K
  '3601ad78-c61c-5231-a6c8-ccda290e4e50',  -- MRK-PERM-12
  '3fa17c14-7529-580a-ae54-9b81d27b8bab',  -- CUT-BOX-RT
  '4551cc5f-e6ad-5adf-a156-8ceae9ec4454',  -- BLD-REPL-100
  '83748fa1-02ff-5f78-a15f-5cb6d9ffad64',  -- SCN-HND-2D
  '7a45544c-9155-52b0-aab7-0fcee1dc786e',  -- PRN-LBL-4IN
  'fa49ddd8-b504-59b1-abe2-e782f6889c44',  -- TAB-CASE-11
  'c2ac3f8f-b9a6-504c-aae1-6c8a9be36d45',  -- HND-TRK-55
  'ccfe2ebe-3f56-55c2-a8de-6ab2cb738d23',  -- PJK-5500
  '2650bf5b-76ff-5139-a288-f75e8130ae09',  -- CRT-STK-L
  'a4649211-eda6-5996-afa4-af0fb1ce792c',  -- BIN-SHLF-S
  '5fdd0fc8-6ce1-5e3c-adb5-609d55ae848a',  -- BIN-SHLF-M
  'a82e33a6-7a3d-5ea1-ac55-a7514d29428b',  -- DRM-55-PL
  '92e0cb31-9eaf-5a14-a232-4812a2e6b398',  -- ABS-SPILL-KT
  'ca8cbf45-bb4f-5ca9-acd7-5c3f91835547',  -- CLN-DEG-1G
  '19d7d9c4-eda6-5f4d-af39-a3e5594acc70',  -- TWL-PPR-12
  'e2b10b64-df89-5dc3-a5c4-426f0fba3b98',  -- BAG-TRSH-55
  'cfa10353-9fa6-55d9-a533-e4808374ba8c',  -- MOP-WET-IND
  'c163141e-d11e-5abc-a6b9-427b86847da5',  -- FIR-EXT-5LB
  '63d1ffd4-ef12-5bf6-a7d0-c48d5589eb12',  -- FAK-50P
  '716bee09-36d6-5b62-a5c2-d290a1faf954',  -- WTR-BTL-24
  'bd0cf25c-6eea-5386-afe0-263edf60a49a'  -- SNK-BAR-48
  );
