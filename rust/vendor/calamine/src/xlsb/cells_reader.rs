// SPDX-License-Identifier: MIT
//
// Copyright 2016-2025, Johann Tuffe.

use std::io::{Read, Seek};

use crate::{
    datatype::DataRef,
    formats::{format_excel_f64, CellFormat},
    utils::{read_f64, read_i32, read_u32, read_usize},
    Cell, CellErrorType, CellType, Data, Dimensions, XlsbError,
};

use super::{cell_format, parse_formula, wide_str, RecordIter};

/// An owned cell value or an ID in the caller's shared-string storage.
#[derive(Debug, Clone, PartialEq)]
pub enum XlsbCellValue {
    /// A decoded value that does not refer to the shared-string table.
    Value(Data),
    /// The original zero-based shared-string ID, including empty strings.
    SharedStringId(usize),
}

impl Default for XlsbCellValue {
    fn default() -> Self {
        Self::Value(Data::Empty)
    }
}

impl CellType for XlsbCellValue {}

/// An XLSB event reader that never borrows or loads shared-string contents.
pub struct XlsbStreamCellsReader<'a, RS: Read + Seek> {
    reader: XlsbCellsReader<'a, RS>,
}

impl<'a, RS: Read + Seek> XlsbStreamCellsReader<'a, RS> {
    pub(crate) fn new(reader: XlsbCellsReader<'a, RS>) -> Self {
        Self { reader }
    }

    /// The worksheet's declared dimensions, before observing actual cells.
    pub fn dimensions(&self) -> Dimensions {
        self.reader.dimensions()
    }

    /// Read the next cell using the same decoder as the standard reader.
    pub fn next_cell(&mut self) -> Result<Option<Cell<XlsbCellValue>>, XlsbError> {
        self.reader.next_cell_value()
    }

    /// Read the next formula using the standard formula decoder.
    pub fn next_formula(&mut self) -> Result<Option<Cell<String>>, XlsbError> {
        self.reader.next_formula()
    }
}

/// A cells reader for xlsb files
pub struct XlsbCellsReader<'a, RS>
where
    RS: Read + Seek,
{
    iter: RecordIter<'a, RS>,
    formats: &'a [CellFormat],
    strings: &'a [String],
    string_count: usize,
    extern_sheets: &'a [String],
    metadata_names: &'a [(String, String)],
    typ: u16,
    row: u32,
    is_1904: bool,
    dimensions: Dimensions,
    buf: Vec<u8>,
    finished: bool,
}

impl<'a, RS> XlsbCellsReader<'a, RS>
where
    RS: Read + Seek,
{
    pub(crate) fn new(
        mut iter: RecordIter<'a, RS>,
        formats: &'a [CellFormat],
        strings: &'a [String],
        extern_sheets: &'a [String],
        metadata_names: &'a [(String, String)],
        is_1904: bool,
        string_count: usize,
    ) -> Result<Self, XlsbError> {
        let mut buf = Vec::with_capacity(1024);
        // BrtWsDim
        let _ = iter.next_skip_blocks(
            0x0094,
            &[
                (0x0081, None), // BrtBeginSheet
                (0x0093, None), // BrtWsProp
            ],
            &mut buf,
        )?;
        let dimensions = parse_dimensions(&buf[..16]);

        // BrtBeginSheetData
        let _ = iter.next_skip_blocks(
            0x0091,
            &[
                (0x0085, Some(0x0086)), // Views
                (0x0025, Some(0x0026)), // AC blocks
                (0x01E5, None),         // BrtWsFmtInfo
                (0x0186, Some(0x0187)), // Col Infos
            ],
            &mut buf,
        )?;

        Ok(XlsbCellsReader {
            iter,
            formats,
            is_1904,
            strings,
            string_count,
            extern_sheets,
            metadata_names,
            dimensions,
            typ: 0,
            row: 0,
            buf,
            finished: false,
        })
    }

    pub fn dimensions(&self) -> Dimensions {
        self.dimensions
    }

    pub fn next_cell(&mut self) -> Result<Option<Cell<DataRef<'a>>>, XlsbError> {
        let Some(cell) = self.next_cell_value()? else {
            return Ok(None);
        };
        let value = match cell.val {
            XlsbCellValue::SharedStringId(id) => {
                let string = self.strings.get(id).ok_or(XlsbError::SharedStringId {
                    id,
                    len: self.strings.len(),
                })?;
                DataRef::SharedString(string)
            }
            XlsbCellValue::Value(value) => match value {
                Data::Empty => DataRef::Empty,
                Data::Int(value) => DataRef::Int(value),
                Data::Float(value) => DataRef::Float(value),
                Data::String(value) => DataRef::String(value),
                Data::Bool(value) => DataRef::Bool(value),
                Data::Error(value) => DataRef::Error(value),
                Data::DateTime(value) => DataRef::DateTime(value),
                Data::DateTimeIso(value) => DataRef::DateTimeIso(value),
                Data::DurationIso(value) => DataRef::DurationIso(value),
            },
        };
        Ok(Some(Cell::new(cell.pos, value)))
    }

    fn next_cell_value(&mut self) -> Result<Option<Cell<XlsbCellValue>>, XlsbError> {
        if self.finished {
            return Ok(None);
        }
        // loop until end of sheet
        let value = loop {
            self.buf.clear();
            self.typ = self.iter.read_type()?;
            let _ = self.iter.fill_buffer(&mut self.buf)?;
            let value = match self.typ {
                // 0x0001 => continue, // Data::Empty, // BrtCellBlank
                0x0002 => {
                    // BrtCellRk MS-XLSB 2.5.122
                    let d100 = (self.buf[8] & 1) != 0;
                    let is_int = (self.buf[8] & 2) != 0;
                    self.buf[8] &= 0xFC;

                    if is_int {
                        let v = (read_i32(&self.buf[8..12]) >> 2) as i64;
                        if d100 {
                            let v = (v as f64) / 100.0;
                            format_excel_f64(v, cell_format(self.formats, &self.buf), self.is_1904)
                        } else {
                            Data::Int(v)
                        }
                    } else {
                        let mut v = [0u8; 8];
                        v[4..].copy_from_slice(&self.buf[8..12]);
                        let v = read_f64(&v);
                        let v = if d100 { v / 100.0 } else { v };
                        format_excel_f64(v, cell_format(self.formats, &self.buf), self.is_1904)
                    }
                }
                0x0003 | 0x000B => {
                    if self.buf.len() < 9 {
                        return Err(XlsbError::EoStream("BrtCellError"));
                    }
                    let error = match self.buf[8] {
                        0x00 => CellErrorType::Null,
                        0x07 => CellErrorType::Div0,
                        0x0F => CellErrorType::Value,
                        0x17 => CellErrorType::Ref,
                        0x1D => CellErrorType::Name,
                        0x24 => CellErrorType::Num,
                        0x2A => CellErrorType::NA,
                        0x2B => CellErrorType::GettingData,
                        c => return Err(XlsbError::CellError(c)),
                    };
                    // BrtCellError | BrtFmlaError
                    Data::Error(error)
                }
                0x0004 | 0x000A => Data::Bool(self.buf[8] != 0), // BrtCellBool or BrtFmlaBool
                0x0005 | 0x0009 => {
                    let v = read_f64(&self.buf[8..16]);
                    format_excel_f64(v, cell_format(self.formats, &self.buf), self.is_1904)
                } // BrtCellReal or BrtFmlaNum
                0x0006 | 0x0008 => Data::String(wide_str(&self.buf[8..], &mut 0)?.into_owned()), // BrtCellSt or BrtFmlaString
                0x0007 => {
                    // BrtCellIsst
                    let isst = read_usize(&self.buf[8..12]);
                    if isst >= self.string_count {
                        return Err(XlsbError::SharedStringId {
                            id: isst,
                            len: self.string_count,
                        });
                    }
                    let col = read_u32(&self.buf);
                    return Ok(Some(Cell::new(
                        (self.row, col),
                        XlsbCellValue::SharedStringId(isst),
                    )));
                }
                0x0000 => {
                    // BrtRowHdr
                    self.row = read_u32(&self.buf);
                    if self.row > 0x0010_0000 {
                        self.finish()?;
                        return Ok(None); // invalid row
                    }
                    continue;
                }
                0x0092 => {
                    self.finish()?;
                    return Ok(None); // BrtEndSheetData
                }
                _ => continue, // anything else, ignore and try next, without changing idx
            };
            break value;
        };
        let col = read_u32(&self.buf);
        Ok(Some(Cell::new(
            (self.row, col),
            XlsbCellValue::Value(value),
        )))
    }

    pub fn next_formula(&mut self) -> Result<Option<Cell<String>>, XlsbError> {
        if self.finished {
            return Ok(None);
        }
        let value = loop {
            self.typ = self.iter.read_type()?;
            let _ = self.iter.fill_buffer(&mut self.buf)?;

            let value = match self.typ {
                // 0x0001 => continue, // Data::Empty, // BrtCellBlank
                0x0008 => {
                    // BrtFmlaString
                    if self.buf.len() < 12 {
                        return Err(XlsbError::EoStream("BrtFmlaString"));
                    }
                    let cch = read_u32(&self.buf[8..]) as usize;
                    let formula_offset = 14usize.saturating_add(cch.saturating_mul(2));
                    let formula = self
                        .buf
                        .get(formula_offset..)
                        .ok_or(XlsbError::EoStream("BrtFmlaString"))?;
                    if formula.len() < 4 {
                        return Err(XlsbError::EoStream("BrtFmlaString"));
                    }
                    let cce = read_u32(formula) as usize;
                    let rgce = formula
                        .get(4..4usize.saturating_add(cce))
                        .ok_or(XlsbError::EoStream("BrtFmlaString"))?;
                    parse_formula(rgce, self.extern_sheets, self.metadata_names)?
                }
                0x0009 => {
                    // BrtFmlaNum
                    let formula = self
                        .buf
                        .get(18..)
                        .ok_or(XlsbError::EoStream("BrtFmlaNum"))?;
                    if formula.len() < 4 {
                        return Err(XlsbError::EoStream("BrtFmlaNum"));
                    }
                    let cce = read_u32(formula) as usize;
                    let rgce = formula
                        .get(4..4usize.saturating_add(cce))
                        .ok_or(XlsbError::EoStream("BrtFmlaNum"))?;
                    parse_formula(rgce, self.extern_sheets, self.metadata_names)?
                }
                0x000A | 0x000B => {
                    // BrtFmlaBool | BrtFmlaError
                    let formula = self
                        .buf
                        .get(11..)
                        .ok_or(XlsbError::EoStream("BrtFmlaBool"))?;
                    if formula.len() < 4 {
                        return Err(XlsbError::EoStream("BrtFmlaBool"));
                    }
                    let cce = read_u32(formula) as usize;
                    let rgce = formula
                        .get(4..4usize.saturating_add(cce))
                        .ok_or(XlsbError::EoStream("BrtFmlaBool"))?;
                    parse_formula(rgce, self.extern_sheets, self.metadata_names)?
                }
                0x0000 => {
                    // BrtRowHdr
                    self.row = read_u32(&self.buf);
                    if self.row > 0x0010_0000 {
                        self.finish()?;
                        return Ok(None); // invalid row
                    }
                    continue;
                }
                0x0092 => {
                    self.finish()?;
                    return Ok(None); // BrtEndSheetData
                }
                _ => continue, // anything else, ignore and try next, without changing idx
            };
            break value;
        };
        let col = read_u32(&self.buf);
        Ok(Some(Cell::new((self.row, col), value)))
    }

    fn finish(&mut self) -> Result<(), XlsbError> {
        self.iter.finish()?;
        self.finished = true;
        Ok(())
    }
}

fn parse_dimensions(buf: &[u8]) -> Dimensions {
    Dimensions {
        start: (read_u32(&buf[0..4]), read_u32(&buf[8..12])),
        end: (read_u32(&buf[4..8]), read_u32(&buf[12..16])),
    }
}
