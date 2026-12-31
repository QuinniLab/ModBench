import {front_2d, recommend} from "./recommend.mjs";

self.onmessage = ({data: {detail, body, range}}) => {
  try {
    const result = range ? {front: front_2d(detail, body)} : recommend(detail, body);
    self.postMessage({result});
  } catch {
    self.postMessage({failed: true});
  }
};
