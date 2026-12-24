import SaveIcon from '@mui/icons-material/Save';
import { Alert, Button, Stack, Typography } from '@mui/material';
import { useEffect, useState } from 'react';
import type { SaveResult } from '../../../prizeSave';

/** 說明出現後先停用按鈕多久。沒有人能在這段時間內看完，這時按到的一定是連按 */
const READ_MS = 1000;

/** 帶進別人新增的獎項後清單會變長，把剛出現的訊息捲到看得到的地方 */
export const reveal = (el: HTMLElement | null) => el?.scrollIntoView({ block: 'center' });

interface Props {
  /** 跟別人剛存的內容撞到同一項 */
  conflict: SaveResult | null;
  /** 同一個工號填在兩項以上時的說明，沒有就是空字串 */
  dup: string;
  valid: boolean;
  dirty: boolean;
  busy: boolean;
  onSave: () => void;
  onRevert: () => void;
}

/** 連按「儲存」的第二下不能被當成已經決定，所以按鈕靠右，左邊留空：螢幕再窄也是換行，不會排到「儲存」原本的位置 */
function Choices({ dup, valid, onSave, onRevert }: Pick<Props, 'dup' | 'valid' | 'onSave' | 'onRevert'>) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setReady(true), READ_MS);
    return () => clearTimeout(t);
  }, []);
  return (
    <>
      <Typography variant="body2" sx={{ mt: 1 }}>
        {dup
          ? `${dup}，一人最多得一項。請先改掉或刪除其中一項，再按「照我的存」。`
          : '「照我的存」會存成你畫面上的內容。'}
        「用別人的」會放棄你所有還沒存的修改。
      </Typography>
      <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap', justifyContent: 'flex-end', mt: 1, pl: 8 }}>
        <Button variant="outlined" color="inherit" disabled={!ready} onClick={onRevert}>用別人的</Button>
        <Button variant="contained" disabled={!ready || !valid} onClick={onSave}>照我的存</Button>
      </Stack>
    </>
  );
}

/** 獎項分頁最下面的存檔區 */
export function PrizeSaveBar({ conflict, dup, valid, dirty, busy, onSave, onRevert }: Props) {
  return (
    <>
      {conflict && (
        <Alert ref={reveal} severity="warning" slotProps={{ message: { sx: { flex: 1 } } }}>
          <Typography variant="body2" sx={{ fontWeight: 700 }}>別人剛好也改了下面的獎項，你的修改還沒有存進去</Typography>
          {conflict.conflicts.map(x => <Typography key={x} variant="body2">{x}</Typography>)}
          {conflict.undecided && <Choices dup={dup} valid={valid} onSave={onSave} onRevert={onRevert} />}
        </Alert>
      )}
      {!conflict?.undecided && (
        <Stack direction="row" spacing={1.5}>
          <Button variant="contained" size="large" startIcon={<SaveIcon />} disabled={!valid || !dirty || busy} onClick={onSave}>儲存</Button>
          <Button size="large" disabled={!dirty || busy} onClick={onRevert}>復原</Button>
        </Stack>
      )}
    </>
  );
}
