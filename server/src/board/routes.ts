import type { Routes } from '../access/index.ts';
import { parse } from '../shared/index.ts';
import { deleteCard, listCards, setCard } from './cards.ts';
import { boardDelta } from './delta.ts';
import { deleteInput, listInput, setInput } from './inputs.ts';

export const boardRoutes: Routes = (v1, { ctx }) => {
  v1.post('/board/list', request => listCards(ctx(request),
    parse(listInput, request.body === undefined ? {} : request.body)));
  v1.post('/board/set', request => setCard(ctx(request), parse(setInput, request.body)));
  v1.post('/board/delete', request => deleteCard(ctx(request), parse(deleteInput, request.body)));
  v1.post('/board/delta', request => boardDelta(ctx(request), request.body));
};
